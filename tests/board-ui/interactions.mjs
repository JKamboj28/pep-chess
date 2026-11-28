import assert from "node:assert/strict";
import { mount, until, wait } from "./dom-fixture.mjs";
import { newGame } from "../../src/pond/local.js";

const markCount = (h, kind) =>
  h.query((e) => e.attrs["data-mark"] === kind).length;
const queue = (h) => h.root.querySelector(".queued-strip");
const storedMoves = (h) => h.read("game")?.moves ?? [];
const labels = (h) =>
  h
    .query((e) => e.localName === "button" && !e.attrs["data-square"])
    .map((e) => e.textContent.trim())
    .filter(Boolean);
async function check(name, opts, test) {
  const h = await mount(opts);
  try {
    await test(h);
    assert.deepEqual(h.net, []);
    console.log("PASS " + name);
  } finally {
    h.stop();
  }
}

await check(
  "Right drag draws oriented arrow, right click draws a circle, reapplying removes marks, and left input clears them",
  {},
  async (h) => {
    await h.right("c2", "c6");
    assert.equal(markCount(h, "arrow"), 1);
    assert.equal(markCount(h, "circle"), 0);
    const line = h.root.querySelector('[data-mark="arrow"] line');
    assert.equal(line.getAttribute("x1"), "2.5");
    assert.ok(
      Number(line.getAttribute("y1")) > Number(line.getAttribute("y2")),
    );
    await h.right("f4");
    assert.equal(markCount(h, "circle"), 1);
    const circ = h.root.querySelector('[data-mark="circle"]');
    assert.equal(circ.getAttribute("cx"), "5.5");
    assert.equal(circ.getAttribute("cy"), "4.5");
    await h.right("c2", "c6");
    assert.equal(markCount(h, "arrow"), 0);
    assert.equal(markCount(h, "circle"), 1);
    await h.right("f4");
    assert.equal(markCount(h, "circle"), 0);
    await h.right("c2", "c6");
    await h.tap("e2");
    assert.equal(markCount(h, "arrow"), 0);
    assert.equal(storedMoves(h).length, 0);
  },
);

await check(
  "Legal premove stays queued, applies only after the packaged bot replies, and square-to-square movement is animated",
  { holdBot: true },
  async (h) => {
    await h.tap("e2");
    await h.tap("e4");
    const held = await until(
      () => h.pending.shift(),
      "actual first bot response",
    );
    assert.equal(storedMoves(h).length, 1);
    const pawnFlight = await until(
      () =>
        h.doc.animations.find(
          (a) => a.element.parentElement?.dataset.square === "e4",
        ),
      "e2–e4 animation",
    );
    assert.equal(pawnFlight.keyframes[0].transform, "translate(0px,160px)");
    assert.equal(pawnFlight.keyframes.at(-1).transform, "translate(0,0)");
    assert.ok(pawnFlight.options.duration > 0);
    await h.tap("g1");
    await h.tap("f3");
    const queued = queue(h);
    assert.ok(
      queued?.textContent.includes("g1") && queued.textContent.includes("f3"),
      "queued endpoints must be visible",
    );
    assert.equal(
      storedMoves(h).length,
      1,
      "premove must not apply before the bot response",
    );
    held.deliver();
    await until(() => storedMoves(h).length === 3, "applied premove");
    const moves = storedMoves(h);
    assert.deepEqual(
      moves.map((m) => m.color),
      ["w", "b", "w"],
    );
    assert.deepEqual(
      [moves[1].from, moves[1].to],
      [held.data.from, held.data.to],
    );
    assert.equal(moves[2].san, "Nf3");
    assert.equal(h.sq("f3").getAttribute("aria-label"), "f3 white knight");
    assert.equal(queue(h), null);
    assert.ok(
      h.doc.animations.some(
        (a) => a.element.parentElement?.dataset.square === "f3",
      ),
      "applying a premove should animate its visible piece",
    );
  },
);

const capturedGame = newGame(
  {
    mode: "bot",
    color: "b",
    level: "medium",
    fen: "4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1",
  },
  Date.now(),
);
await check(
  "An otherwise plausible premove from a piece captured by the bot is discarded without changing the move record",
  { holdBot: true, memory: { game: capturedGame, armed: true } },
  async (h) => {
    const held = await until(() => h.pending.shift(), "bot tactical response");
    assert.equal(held.data.from, "d2");
    assert.equal(held.data.to, "d5");
    await h.tap("d5");
    await h.tap("g2");
    assert.ok(queue(h)?.textContent.includes("g2"));
    assert.equal(storedMoves(h).length, 0);
    held.deliver();
    await until(
      () => storedMoves(h).length === 1 && !queue(h),
      "invalid premove discarded",
    );
    assert.equal(storedMoves(h)[0].san, "Rxd5");
    assert.equal(h.sq("g2").getAttribute("aria-label"), "g2 empty");
    assert.equal(h.sq("d5").getAttribute("aria-label"), "d5 white rook");
    assert.match(h.root.textContent, /premove cancelled/i);
    await h.tap("e8");
    await h.tap("f7");
    await until(
      () => storedMoves(h).length === 2,
      "black can move after the discard",
    );
    assert.equal(storedMoves(h)[1].san, "Kf7");
  },
);

await check(
  "A player can cancel a premove before the bot response",
  { holdBot: true },
  async (h) => {
    await h.tap("e2");
    await h.tap("e4");
    const held = await until(() => h.pending.shift(), "bot response");
    await h.tap("g1");
    await h.tap("f3");
    const cancel = queue(h)?.querySelector("button");
    assert.ok(cancel);
    cancel.click();
    await until(() => !queue(h), "cancelled queue");
    held.deliver();
    await until(() => storedMoves(h).length === 2, "black response only");
    await wait(40);
    assert.equal(storedMoves(h).length, 2);
    assert.equal(h.sq("g1").attrs["aria-label"], "g1 white knight");
  },
);

await check(
  "Reduced-motion preference suppresses square-to-square animation",
  { holdBot: true, reducedMotion: true },
  async (h) => {
    await h.tap("e2");
    await h.tap("e4");
    await until(() => storedMoves(h).length === 1, "local pawn move");
    assert.equal(h.doc.animations.length, 0);
  },
);

await check(
  "The offline PEP/deposit mode explains availability and cannot create a deposit address",
  {},
  async (h) => {
    const online =
      h.button("Online") ||
      h.query(
        (e) => e.localName === "button" && e.textContent.includes("Online"),
      )[0];
    assert.ok(online, labels(h));
    online.click();
    await wait(25);
    const account = h
      .query(
        (e) =>
          e.localName === "button" &&
          /(play for pep|pep stake|staked|deposit|stake pep)/i.test(
            e.textContent,
          ) &&
          !e.hasAttribute("data-square"),
      )
      .find((e) => !e.hasAttribute("disabled"));
    if (account) {
      account.click();
      await wait(25);
    }
    const description = h.root.textContent;
    assert.match(description, /deposit|staking|stak(?:e|ed|es)|wager/i);
    assert.match(
      description,
      /hosted|offline|server|wallet-enabled|wallet service/i,
    );
    assert.ok(
      !h.query(
        (e) =>
          e.localName === "input" &&
          /payout address|deposit address/i.test(
            (e.attrs.placeholder || "") + " " + (e.attrs["aria-label"] || ""),
          ),
      ).length,
    );
    assert.ok(
      !h.query(
        (e) =>
          e.localName === "button" &&
          /create.{0,15}deposit/i.test(e.textContent),
      ).length,
    );
  },
);

await check(
  "The wallet-enabled server shows independent free and deposit modes with chain and stake input",
  {
    health: {
      ok: true,
      multiplayer: true,
      stakingAvailable: true,
      chain: "regtest",
      transport: "socket",
    },
  },
  async (h) => {
    h.button("Online").click();
    await until(() => h.button("Create free room"), "free room option");
    assert.equal(
      h.query((e) => e.attrs["aria-label"] === "PEP stake per player").length,
      0,
    );
    h.button("PEP deposit").click();
    await until(() => h.button("Create PEP room"), "deposit room option");
    assert.match(h.root.textContent, /PEP stake · regtest/);
    assert.equal(
      h.query((e) => e.attrs["aria-label"] === "PEP stake per player").length,
      1,
    );
    assert.ok(
      h.button("Create PEP room").hasAttribute("disabled"),
      "a positive stake is required",
    );
    h.button("Free online").click();
    await until(() => h.button("Create free room"), "return to free");
    assert.equal(
      h.query((e) => e.attrs["aria-label"] === "PEP stake per player").length,
      0,
    );
  },
);
await check(
  "Hosted free server exposes a deposit server link only when configured",
  {
    health: {
      ok: true,
      multiplayer: true,
      stakingAvailable: false,
      transport: "polling",
      depositGameUrl: "https://wallet.example.org",
    },
  },
  async (h) => {
    h.button("Online").click();
    await until(() => h.button("Create free room"), "free option ready");
    h.button("PEP deposit").click();
    const link = await until(
      () =>
        h.query(
          (e) =>
            e.localName === "a" &&
            e.textContent.includes("Open PEP deposit server"),
        )[0],
      "deposit handoff",
    );
    assert.equal(
      link.getAttribute("href"),
      "https://wallet.example.org/?mode=deposit",
    );
    assert.equal(
      h.query((e) => e.attrs["aria-label"] === "PEP stake per player").length,
      0,
    );
  },
);

await check(
  "Ordinary moves tap once, en passant captures clack twice, and mute survives further moves",
  { memory: { game: newGame({ mode: "local" }), armed: true } },
  async (h) => {
    const hits = [];
    h.win.AudioContext = class {
      state = "suspended";
      currentTime = 1;
      resume() { this.state = "running"; return Promise.resolve(); }
      createOscillator() {
        return {
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {}, stop() {},
          start(time) { hits.push(time); },
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
    };
    assert.ok(h.button("Mute sound"));
    for (const [from, to] of [["e2", "e4"], ["a7", "a6"], ["e4", "e5"], ["d7", "d5"]]) {
      await h.tap(from);
      await h.tap(to);
    }
    assert.equal(hits.length, 4);
    await h.tap("e5");
    await h.tap("d6");
    assert.equal(storedMoves(h).at(-1).captured, "p");
    assert.deepEqual(hits.slice(4), [1, 1.048]);
    h.button("Mute sound").click();
    await until(() => h.button("Enable sound"), "mute setting");
    assert.equal(h.read("boardSound"), false);
    await h.tap("c7");
    await h.tap("d6");
    assert.equal(storedMoves(h).at(-1).captured, "p");
    assert.equal(hits.length, 6);
    h.button("Enable sound").click();
    await until(() => h.button("Mute sound"), "sound restored");
    assert.equal(hits.length, 6, "unmuting must not replay the last capture");
  },
);
