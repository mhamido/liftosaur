import { IThunk } from "./types";
import {
  ILocalSyncPairing,
  LocalSync_describeResponse,
  LocalSync_notPairedMessage,
  LocalSync_unreachableMessage,
  LocalSync_uploadUrl,
} from "../models/localSync";
import { LocalSyncPairingStore_get, LocalSyncPairingStore_set } from "../utils/localSyncPairingStore";
import { Dialog_alert, Dialog_confirm } from "../utils/dialog";

export function Thunk_sendToLaptop(): IThunk {
  return async (dispatch, getState) => {
    const pairing = LocalSyncPairingStore_get();
    if (pairing == null) {
      Dialog_alert(LocalSync_notPairedMessage());
      return;
    }
    let response: Response;
    try {
      response = await fetch(LocalSync_uploadUrl(pairing), {
        method: "POST",
        headers: { Authorization: `Bearer ${pairing.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(getState().storage),
      });
    } catch {
      Dialog_alert(LocalSync_unreachableMessage(pairing));
      return;
    }
    const body: unknown = await response.json().catch(() => undefined);
    Dialog_alert(LocalSync_describeResponse(response.status, body).message);
  };
}

export function Thunk_pairWithLaptop(pairing: ILocalSyncPairing): IThunk {
  return async (dispatch) => {
    LocalSyncPairingStore_set(pairing);
    if (await Dialog_confirm(`Paired with the laptop at ${pairing.url}. Send your data to it now?`)) {
      dispatch(Thunk_sendToLaptop());
    }
  };
}
