import { lb } from "lens-shmens";
import { IThunk } from "./types";
import {
  ILocalSyncPairing,
  LocalSync_appliedUrl,
  LocalSync_describeResponse,
  LocalSync_notPairedMessage,
  LocalSync_offerMessage,
  LocalSync_parseOffer,
  LocalSync_rejectedUrl,
  LocalSync_unreachableMessage,
  LocalSync_uploadUrl,
} from "../models/localSync";
import { LaptopChangeSummary_describe } from "../models/laptopChangeSummary";
import { IState, updateState } from "../models/state";
import { Storage_get, Storage_mergeStorage } from "../models/storage";
import { HistoryDelta_sortNewestFirst } from "../utils/historyDelta";
import { LocalSyncPairingStore_get, LocalSyncPairingStore_set } from "../utils/localSyncPairingStore";
import { Dialog_alert, Dialog_choice, Dialog_confirm } from "../utils/dialog";

const APPLY = 0;
const DISCARD = 1;

async function post(
  url: string,
  pairing: ILocalSyncPairing,
  body: unknown
): Promise<{ status: number; body: unknown } | undefined> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${pairing.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  } catch {
    return undefined;
  }
}

export function Thunk_syncWithLaptop(): IThunk {
  return async (dispatch, getState) => {
    const pairing = LocalSyncPairingStore_get();
    if (pairing == null) {
      Dialog_alert(LocalSync_notPairedMessage());
      return;
    }
    const uploaded = await post(LocalSync_uploadUrl(pairing), pairing, getState().storage);
    if (uploaded == null) {
      Dialog_alert(LocalSync_unreachableMessage(pairing));
      return;
    }
    const outcome = LocalSync_describeResponse(uploaded.status, uploaded.body);
    const offer = outcome.ok ? LocalSync_parseOffer(uploaded.body) : undefined;
    if (offer == null) {
      Dialog_alert(outcome.message);
      return;
    }
    const laptop = Storage_get(offer.storage, false);
    if (!laptop.success) {
      Dialog_alert(`The laptop sent changes this app cannot read:\n\n${laptop.error.slice(0, 5).join("\n")}`);
      return;
    }
    const before = getState();
    const effects = LaptopChangeSummary_describe(
      before.storage,
      Storage_mergeStorage(before.storage, laptop.data, before.deviceId)
    );
    if (effects.length === 0) {
      await post(LocalSync_appliedUrl(pairing, offer.throughSeq), pairing, before.storage);
      Dialog_alert(`${outcome.message} The laptop's changes are already on this phone.`);
      return;
    }
    const choice = await Dialog_choice("Changes from laptop", LocalSync_offerMessage(offer.descriptions, effects), [
      "Apply",
      "Discard",
    ]);
    if (choice === APPLY) {
      const now = getState();
      const merged = Storage_mergeStorage(now.storage, laptop.data, now.deviceId);
      const next = { ...merged, history: HistoryDelta_sortNewestFirst(merged.history) };
      updateState(dispatch, [lb<IState>().p("storage").record(next)], "Merge laptop storage");
      const applied = await post(LocalSync_appliedUrl(pairing, offer.throughSeq), pairing, next);
      Dialog_alert(
        applied?.status === 200
          ? "Applied the laptop's changes."
          : "Applied the laptop's changes. The laptop did not confirm, so sync again to clear its list."
      );
    } else if (choice === DISCARD) {
      const rejected = await post(LocalSync_rejectedUrl(pairing), pairing, {});
      Dialog_alert(
        rejected?.status === 200
          ? "Discarded the laptop's changes. The laptop now matches this phone."
          : LocalSync_unreachableMessage(pairing)
      );
    }
  };
}

export function Thunk_pairWithLaptop(pairing: ILocalSyncPairing): IThunk {
  return async (dispatch) => {
    LocalSyncPairingStore_set(pairing);
    if (await Dialog_confirm(`Paired with the laptop at ${pairing.url}. Sync with it now?`)) {
      dispatch(Thunk_syncWithLaptop());
    }
  };
}
