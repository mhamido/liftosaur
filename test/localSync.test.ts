import "mocha";
import { expect } from "chai";
import { LocalSync_describeResponse, LocalSync_parsePairingLink, LocalSync_uploadUrl } from "../src/models/localSync";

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
});
