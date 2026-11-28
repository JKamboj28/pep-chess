import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient

import escrow
import main
import wallet

TOKEN = "test-only-service-token-at-least-32-characters"


class RulesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        env = patch.dict(os.environ, PEP_DB_PATH=str(Path(self.temp.name)/"test.sqlite"), PEP_SERVICE_TOKEN=TOKEN)
        env.start()
        self.addCleanup(env.stop)
        escrow.initialize()
        self.client = TestClient(main.app, headers={"Authorization": "Bearer "+TOKEN})
        self.addCleanup(self.client.close)

    def test_auth_and_offline_free_match(self):
        self.assertEqual(TestClient(main.app).post("/api/matches", json={}).status_code, 401)
        self.assertEqual(self.client.get("/health", headers={"Authorization": "Bearer incorrect"}).status_code, 401)
        with patch.object(wallet, "pep_rpc", side_effect=AssertionError("A free match called the wallet")):
            game = self.client.post("/api/matches", json={}).json()
            url = "/api/matches/"+game["matchId"]
            self.assertEqual(self.client.get(url).json()["status"], "ready_to_play")
            self.assertEqual(self.client.post(url+"/result", json={"result":"draw"}).json()["status"], "settled")
            self.assertEqual(self.client.post(url+"/abort").status_code, 409)
            self.assertEqual(self.client.get(url).json()["txIds"], [])

    def test_invalid_terms_never_call_the_wallet(self):
        with patch.object(wallet, "pep_rpc", side_effect=AssertionError("Invalid terms reached wallet")):
            for value in ["-1", "0.1", "10000001", "1.000000001", "NaN", "Infinity"]:
                reply = self.client.post("/api/matches", json={"external_id":"test","stake":value})
                self.assertEqual(reply.status_code, 422, value)
            self.assertEqual(self.client.post("/api/matches", json={"stake":10}).status_code, 422)

    def test_idempotency_key_cannot_change_terms(self):
        created = self.client.post("/api/matches", json={"external_id":"room"}).json()
        self.assertEqual(self.client.post("/api/matches", json={"external_id":"room"}).json()["matchId"],created["matchId"])
        self.assertEqual(self.client.post("/api/matches", json={"external_id":"room","stake":"5"}).status_code,409)


if __name__ == "__main__":
    unittest.main()
