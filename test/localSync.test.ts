import "mocha";
import { expect } from "chai";
import {
  LocalSync_appliedUrl,
  LocalSync_describeResponse,
  LocalSync_parseOffer,
  LocalSync_parsePairingLink,
  LocalSync_rejectedUrl,
  LocalSync_uploadUrl,
} from "../src/models/localSync";
import { LaptopChangeSummary_describe } from "../src/models/laptopChangeSummary";
import { Program_create } from "../src/models/program";
import { Storage_getDefault } from "../src/models/storage";
import { IProgram, IStorage } from "../src/types";
import { fxDay, fxEntry, fxRecord, fxSet, fxStats } from "./liftographFixtures";

describe("LocalSync", () => {
  const token = "fdae54dd04e9efed9c087290b9c259cf";

  it("parses the pairing link the laptop's pairing page links to", () => {
    const pairing = LocalSync_parsePairingLink(
      `com.liftosaur.www://local-sync?url=http%3A%2F%2F192.168.1.20%3A8765&token=${token}`
    );
    expect(pairing).to.deep.equal({ url: "http://192.168.1.20:8765", token });
    expect(LocalSync_uploadUrl(pairing!)).to.equal("http://192.168.1.20:8765/upload");
  });

  it("ignores links for other features", () => {
    expect(LocalSync_parsePairingLink("com.liftosaur.www://apple-callback?code=1")).to.equal(undefined);
    expect(LocalSync_parsePairingLink("https://www.liftosaur.com/p/abc")).to.equal(undefined);
  });

  it("rejects a laptop url with a path, so an upload cannot be redirected elsewhere", () => {
    const link = `com.liftosaur.www://local-sync?url=${encodeURIComponent("http://192.168.1.20:8765/x")}&token=${token}`;
    expect(LocalSync_parsePairingLink(link)).to.equal(undefined);
  });

  it("rejects a malformed token or broken escaping", () => {
    const url = encodeURIComponent("http://192.168.1.20:8765");
    expect(LocalSync_parsePairingLink(`com.liftosaur.www://local-sync?url=${url}&token=short`)).to.equal(undefined);
    expect(LocalSync_parsePairingLink(`com.liftosaur.www://local-sync?url=%E0%A4%A&token=${token}`)).to.equal(
      undefined
    );
  });

  it("describes a successful upload with the workout count and laptop name", () => {
    expect(LocalSync_describeResponse(200, { ok: true, historyRecords: 42, laptop: "mbp.local" })).to.deep.equal({
      ok: true,
      message: "Sent 42 workouts to mbp.local.",
    });
  });

  it("tells the user to pair again when the laptop rejects the token", () => {
    const outcome = LocalSync_describeResponse(401, { error: "Wrong pairing token. Pair again." });
    expect(outcome.ok).to.equal(false);
    expect(outcome.message).to.contain("npm run local:pair");
  });

  it("passes the laptop's validation details through", () => {
    const outcome = LocalSync_describeResponse(422, { error: "Not valid Liftosaur data", details: ["storage.x"] });
    expect(outcome.message).to.contain("Not valid Liftosaur data");
    expect(outcome.message).to.contain("storage.x");
  });

  it("reads the laptop's offer from an upload response, and ignores a response without one", () => {
    const storage = { programs: [] };
    expect(
      LocalSync_parseOffer({ ok: true, changes: { throughSeq: 3, descriptions: ["create_program", 7], storage } })
    ).to.deep.equal({ throughSeq: 3, descriptions: ["create_program"], storage });
    expect(LocalSync_parseOffer({ ok: true, historyRecords: 1 })).to.equal(undefined);
    expect(LocalSync_parseOffer({ changes: { throughSeq: "3", descriptions: [], storage } })).to.equal(undefined);
  });

  it("builds the applied and rejected urls from the pairing", () => {
    const pairing = { url: "http://192.168.1.20:8765", token };
    expect(LocalSync_appliedUrl(pairing, 4)).to.equal("http://192.168.1.20:8765/applied?through=4");
    expect(LocalSync_rejectedUrl(pairing)).to.equal("http://192.168.1.20:8765/rejected");
  });
});

describe("LaptopChangeSummary", () => {
  const squat = (): ReturnType<typeof fxEntry> => fxEntry("squat", [fxSet(225, 5)]);
  const program = (id: string, name: string, text: string): IProgram =>
    ({
      ...Program_create(name, id),
      planner: { vtype: "planner", name, weeks: [{ name: text, days: [] }] },
    }) as IProgram;

  it("lists new, changed and removed items by name", () => {
    const kept = fxRecord(fxDay(2026, 1, 1), [squat()]);
    const removed = fxRecord(fxDay(2026, 1, 2), [squat()]);
    const before: IStorage = {
      ...Storage_getDefault(),
      programs: [program("a", "PPL", "1")],
      history: [kept, removed],
    };
    const after: IStorage = {
      ...before,
      programs: [program("a", "PPL", "2"), program("b", "5/3/1", "1")],
      currentProgramId: "b",
      history: [kept],
    };
    expect(LaptopChangeSummary_describe(before, after)).to.deep.equal([
      "Changed program: PPL",
      "New program: 5/3/1",
      "Current program: 5/3/1",
      "Removed workout: 2026-01-02",
    ]);
  });

  it("reports nothing when the merge leaves the phone as it was", () => {
    const storage = Storage_getDefault();
    expect(LaptopChangeSummary_describe(storage, structuredClone(storage))).to.deep.equal([]);
  });

  it("names a new measurement", () => {
    const before = Storage_getDefault();
    const after: IStorage = { ...before, stats: fxStats([[fxDay(2026, 1, 1), 180]]) };
    expect(LaptopChangeSummary_describe(before, after)).to.deep.equal(["New weight measurement"]);
  });
});
