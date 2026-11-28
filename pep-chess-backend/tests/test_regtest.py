"""Run with PEPECOIND=/path/to/pepecoind python -m unittest discover -s tests -v.
Starts two isolated Core regtest nodes in fresh directories; never contacts a live wallet.
"""
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
import escrow
import main
import wallet
from rpc import WalletError

BIN = os.getenv("PEPECOIND") or shutil.which("pepecoind")
TOKEN = "regtest-private-service-credential-123456"


def wait_until(condition, seconds=20):
    limit = time.monotonic()+seconds
    last = None
    while time.monotonic() < limit:
        try:
            if condition():
                return
        except (OSError, ValueError) as exc:
            last = exc
        time.sleep(.08)
    raise RuntimeError(f"regtest timed out: {last}")


class Node:
    def __init__(self, root, port, rpc_port, peer=None):
        self.root = Path(root)
        self.root.mkdir()
        self.url = f"http://127.0.0.1:{rpc_port}"
        self.cookie = self.root/"regtest"/".cookie"
        args = [BIN, "-regtest", "-server", "-dnsseed=0", "-discover=0", "-listenonion=0",
                "-upnp=0", "-bind=127.0.0.1", f"-datadir={self.root}", f"-port={port}",
                f"-rpcport={rpc_port}", "-rpcbind=127.0.0.1", "-rpcallowip=127.0.0.1"]
        args += [f"-connect=127.0.0.1:{peer}"] if peer else ["-connect=0"]
        self.log = (self.root/"node.log").open("w")
        self.proc = subprocess.Popen(args, stdout=self.log, stderr=self.log)
        try:
            wait_until(lambda: self.call("getblockchaininfo")["chain"] == "regtest")
        except Exception:
            self.close()
            raise
    def call(self, method, *params):
        authorization = base64.b64encode(self.cookie.read_bytes().strip()).decode()
        req = Request(self.url, json.dumps({"id":"regtest","method":method,"params":params}).encode(),
                      headers={"Authorization":"Basic "+authorization,"Content-Type":"application/json"})
        try:
            with urlopen(req, timeout=5) as res:
                return json.load(res, parse_float=Decimal)["result"]
        except HTTPError as exc:
            with exc:
                detail = exc.read().decode(errors="replace")
            raise OSError(detail) from exc
    def close(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        self.log.close()


@unittest.skipUnless(BIN, "Set PEPECOIND to run real wallet integration tests")
class Regtest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        sockets = [socket.socket() for _ in range(4)]
        for s in sockets:
            s.bind(("127.0.0.1",0))
        p = [s.getsockname()[1] for s in sockets]
        for s in sockets:
            s.close()
        cls.custodian = Node(root/"custodian", p[0],p[1])
        cls.addClassCleanup(cls.custodian.close)
        cls.player = Node(root/"player", p[2],p[3],peer=p[0])
        cls.addClassCleanup(cls.player.close)
        wait_until(lambda: cls.player.call("getconnectioncount") >=1)
        env = patch.dict(os.environ, PEP_CHAIN="regtest",PEP_DB_PATH=str(root/"escrow.sqlite"),
                         PEP_RPC_URL=cls.custodian.url,PEP_RPC_COOKIE=str(cls.custodian.cookie),
                         PEP_SERVICE_TOKEN=TOKEN,PEP_CONFIRMATIONS="1")
        env.start()
        cls.addClassCleanup(env.stop)
        escrow.initialize()
        cls.client = TestClient(main.app, headers={"Authorization":"Bearer "+TOKEN})
        cls.addClassCleanup(cls.client.close)
        cls.player.call("generate", 110)
        cls.sync()

    @classmethod
    def sync(cls):
        block = cls.player.call("getbestblockhash")
        wait_until(lambda: cls.custodian.call("getbestblockhash")==block)
    def mine(self):
        # A block mined immediately after the other node broadcasts a payment
        # can legitimately omit it until its inventory message arrives.
        awaiting = set(self.custodian.call("getrawmempool"))
        wait_until(lambda: awaiting.issubset(self.player.call("getrawmempool")), 60)
        self.player.call("generate",1)
        self.sync()

    def create(self, stake="5"):
        addresses = {s:self.player.call("getnewaddress") for s in wallet.SIDES}
        payload = {"external_id":uuid.uuid4().hex,"stake":stake,
                   **{s+"_address":v for s,v in addresses.items()}}
        initial = self.client.post("/api/matches",json=payload)
        self.assertEqual(initial.status_code,200,initial.text)
        game = initial.json()
        self.assertEqual(self.client.post("/api/matches",json=payload).json()["matchId"],game["matchId"])
        return "/api/matches/"+game["matchId"],game,addresses

    def deposit(self, game, side, amount):
        self.player.call("sendtoaddress",game[side+"Escrow"],str(amount))

    def response(self, reply):
        self.assertEqual(reply.status_code,200,reply.text)
        return reply.json()

    def test_check_chain_and_external_addresses(self):
        self.assertEqual(self.client.get("/health").json()["chain"],"regtest")
        with patch.dict(os.environ,PEP_CHAIN="main"):
            self.assertEqual(self.client.get("/health").status_code,503)
        address=self.custodian.call("getnewaddress")
        res=self.client.post("/api/matches",json={"external_id":"self","stake":"3",
                                                 "white_address":address,"black_address":address})
        self.assertEqual(res.status_code,422)

    def test_concurrent_result_after_lost_ack_pays_winner_once(self):
        url,game,addresses=self.create("5.12")
        self.deposit(game,"white","2.00000001")
        self.mine()
        self.assertIn("3.11999999", self.response(self.client.get(url))["underDepositMessage"])
        self.assertEqual(self.client.post(url+"/result",json={"result":"white"}).status_code,409)
        self.deposit(game,"white","3.11999999")
        self.deposit(game,"black","5.12")
        self.assertEqual(self.response(self.client.get(url))["confirmedDeposits"],0)
        self.mine()
        self.assertEqual(self.response(self.client.get(url))["status"],"ready_to_play")
        broadcast = wallet.broadcast
        def lost_ack(raw,txid):
            broadcast(raw,txid)
            raise WalletError("Lost acknowledge after the node accepted the payment")
        with patch.object(wallet,"broadcast",lost_ack):
            self.assertEqual(self.client.post(url+"/result",json={"result":"white"}).status_code,503)
        with escrow.database() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM payments WHERE match_id=? AND sent=0",
                                        (game["matchId"],)).fetchone()[0],1)
        escrow.initialize()  # restart against the same disk-backed journal
        with ThreadPoolExecutor(max_workers=3) as pool:
            replies=list(pool.map(lambda _:self.client.post(url+"/result",json={"result":"white"}),range(3)))
        state=self.response(replies[0])
        self.assertTrue(all(self.response(r)["txIds"]==state["txIds"] for r in replies))
        self.assertEqual(len(state["txIds"]),1)
        self.assertEqual(state["status"],"settled")
        self.mine()
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["white"],1),
                         Decimal("10.24")-Decimal(state["networkFee"]))
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["black"],1),0)
        self.assertEqual(self.client.post(url+"/abort").status_code,409)

    def test_auto_surplus_and_draw(self):
        url,game,addresses=self.create()
        self.deposit(game,"white","7.2")
        self.deposit(game,"black","5")
        self.mine()
        interim=self.response(self.client.get(url))
        self.assertEqual(interim["whiteExtraAmount"],2.2)
        self.assertEqual(len(interim["txIds"]),1)
        self.mine()
        self.assertEqual(self.response(self.client.get(url))["status"],"ready_to_play")
        state=self.response(self.client.post(url+"/result",json={"result":"draw"}))
        self.assertEqual(state["status"],"settled")
        self.assertEqual(len(state["txIds"]),2)
        self.mine()
        total=sum(self.player.call("getreceivedbyaddress",a,1) for a in addresses.values())
        self.assertEqual(total,Decimal("12.2")-Decimal(state["networkFee"]))

    def test_mined_payment_recovery_and_unpayable_surplus(self):
        url,game,addresses=self.create()
        self.deposit(game,"white","5.00000001")
        self.deposit(game,"black","5")
        self.mine()
        broadcast = wallet.broadcast
        def mined_before_ack(raw,txid):
            broadcast(raw,txid)
            self.mine()
            raise WalletError("The service terminated after confirmation but before committing its receipt")
        with patch.object(wallet,"broadcast",mined_before_ack):
            reply=self.client.post(url+"/result",json={"result":"black"})
            self.assertEqual(reply.status_code,503,reply.text)
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["white"],1),0)
        state=self.response(self.client.get(url))
        self.assertEqual(state["status"],"settled")
        self.assertEqual(len(state["txIds"]),1)
        self.assertFalse(state["whiteExtraRefunded"])
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["black"],1),
                         Decimal("10.00000001")-Decimal(state["networkFee"]))
        self.assertEqual(self.response(self.client.get(url))["txIds"],state["txIds"])

    def test_abort_with_late_confirmation(self):
        url,game,addresses=self.create()
        self.deposit(game,"black","2")
        self.assertEqual(self.response(self.client.post(url+"/abort"))["status"],"aborted")
        self.mine()
        state=self.response(self.client.get(url))
        self.assertEqual(len(state["txIds"]),1)
        self.mine()
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["black"],1),
                         Decimal("2")-Decimal(state["networkFee"]))
        again=self.response(self.client.post(url+"/abort"))
        self.assertEqual(again["txIds"],state["txIds"])

    def test_platform_fee_on_wins_only_and_frozen_per_match(self):
        fee_address=self.player.call("getnewaddress")
        with patch.dict(os.environ,PEP_PLATFORM_FEE_BPS="200",PEP_PLATFORM_FEE_ADDRESS=fee_address):
            self.assertEqual(self.client.get("/health").json()["platformFeeBps"],200)
            url,game,addresses=self.create("10")
            durl,dgame,daddresses=self.create("10")
        # The environment no longer has a fee; the matches keep theirs.
        for g in (game,dgame):
            self.deposit(g,"white","10")
            self.deposit(g,"black","10")
        self.mine()
        win=self.response(self.client.post(url+"/result",json={"result":"black"}))
        draw=self.response(self.client.post(durl+"/result",json={"result":"draw"}))
        self.assertEqual((win["status"],draw["status"]),("settled","settled"))
        self.assertEqual((win["platformFeeBps"],win["platformFee"]),(200,"0.4"))
        self.assertEqual(draw["platformFee"],"0")
        self.mine()
        self.assertEqual(self.player.call("getreceivedbyaddress",fee_address,1),Decimal("0.4"))
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["black"],1),
                         Decimal("19.6")-Decimal(win["networkFee"]))
        self.assertEqual(self.player.call("getreceivedbyaddress",addresses["white"],1),0)
        total=sum(self.player.call("getreceivedbyaddress",a,1) for a in daddresses.values())
        self.assertEqual(total,Decimal("20")-Decimal(draw["networkFee"]))

    def test_address_check_pending_deposits_and_two_decimal_stakes(self):
        external=self.player.call("getnewaddress")
        own=self.custodian.call("getnewaddress")
        valid=lambda a:self.response(self.client.post("/api/validate-address",json={"address":a}))["valid"]
        self.assertTrue(valid(external))
        self.assertFalse(valid(own))
        self.assertFalse(valid("PnotARealAddress1111111111111"))
        bad=self.client.post("/api/matches",json={"external_id":uuid.uuid4().hex,"stake":"1.234",
                                                 "white_address":external,"black_address":self.player.call("getnewaddress")})
        self.assertEqual(bad.status_code,422)
        named=self.client.post("/api/matches",json={"external_id":uuid.uuid4().hex,"stake":"2",
                                                   "white_address":external,"black_address":own})
        self.assertEqual(named.status_code,422)
        self.assertIn("Black",named.json()["detail"])
        url,game,addresses=self.create("3")
        self.deposit(game,"white","1.5")
        wait_until(lambda:self.response(self.client.get(url)).get("whitePending")==1.5)
        self.assertEqual(self.response(self.client.get(url))["whiteDeposit"],0)
        self.mine()
        state=self.response(self.client.get(url))
        self.assertEqual((state["whiteDeposit"],state["whitePending"]),(1.5,0))
        self.assertIn("White needs 1.5 more PEP.",state["underDepositMessage"])
        # Every coin in the escrow wallet carries a pepchess: label (dedicated wallet check).
        for u in self.custodian.call("listunspent",0):
            self.assertTrue(u["account"].startswith("pepchess:"),u)
        self.response(self.client.post(url+"/abort"))


if __name__=="__main__":
    unittest.main()
