import { createMMKV } from "react-native-mmkv";
import { ILocalSyncPairing } from "../models/localSync";

// Kept out of IStorage: storage syncs to liftosaur.com, and the laptop token must stay on the phone.
const mmkv = createMMKV({ id: "liftosaur.localsync" });
const PAIRING_KEY = "pairing";

export function LocalSyncPairingStore_get(): ILocalSyncPairing | undefined {
  const raw = mmkv.getString(PAIRING_KEY);
  if (raw == null) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as ILocalSyncPairing;
  } catch {
    return undefined;
  }
}

export function LocalSyncPairingStore_set(pairing: ILocalSyncPairing): void {
  mmkv.set(PAIRING_KEY, JSON.stringify(pairing));
}
