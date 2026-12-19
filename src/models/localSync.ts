export interface ILocalSyncPairing {
  url: string;
  token: string;
}

export interface ILocalSyncOutcome {
  ok: boolean;
  message: string;
}

export interface ILocalSyncOffer {
  throughSeq: number;
  descriptions: string[];
  storage: Record<string, unknown>;
}

const PAIRING_PREFIX = "com.liftosaur.www://local-sync?";
const LAPTOP_URL = /^http:\/\/[A-Za-z0-9.\-]+:\d{1,5}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const PAIR_COMMAND = "npm run local:pair";

function queryParams(query: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const part of query.split("&")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      try {
        params[decodeURIComponent(part.slice(0, eq))] = decodeURIComponent(part.slice(eq + 1));
      } catch {
        return {};
      }
    }
  }
  return params;
}

export function LocalSync_parsePairingLink(link: string): ILocalSyncPairing | undefined {
  if (!link.startsWith(PAIRING_PREFIX)) {
    return undefined;
  }
  const { url, token } = queryParams(link.slice(PAIRING_PREFIX.length));
  if (url == null || token == null || !LAPTOP_URL.test(url) || !TOKEN.test(token)) {
    return undefined;
  }
  return { url, token };
}

export function LocalSync_uploadUrl(pairing: ILocalSyncPairing): string {
  return `${pairing.url}/upload`;
}

export function LocalSync_appliedUrl(pairing: ILocalSyncPairing, throughSeq: number): string {
  return `${pairing.url}/applied?through=${throughSeq}`;
}

export function LocalSync_rejectedUrl(pairing: ILocalSyncPairing): string {
  return `${pairing.url}/rejected`;
}

export function LocalSync_parseOffer(body: unknown): ILocalSyncOffer | undefined {
  const changes = body != null && typeof body === "object" ? (body as Record<string, unknown>).changes : undefined;
  if (changes == null || typeof changes !== "object") {
    return undefined;
  }
  const { throughSeq, descriptions, storage } = changes as Record<string, unknown>;
  if (
    typeof throughSeq !== "number" ||
    !Number.isInteger(throughSeq) ||
    !Array.isArray(descriptions) ||
    storage == null ||
    typeof storage !== "object"
  ) {
    return undefined;
  }
  return {
    throughSeq,
    descriptions: descriptions.filter((d): d is string => typeof d === "string"),
    storage: storage as Record<string, unknown>,
  };
}

export function LocalSync_offerMessage(laptopSteps: string[], effects: string[]): string {
  const steps = laptopSteps.length === 1 ? "1 change" : `${laptopSteps.length} changes`;
  return `The laptop made ${steps}. Applying them will:\n\n${effects.map((e) => `• ${e}`).join("\n")}`;
}

export function LocalSync_notPairedMessage(): string {
  return `This phone is not paired with a laptop yet. On the laptop, run "${PAIR_COMMAND}" in the Liftosaur folder, then scan the QR code with the phone camera.`;
}

export function LocalSync_unreachableMessage(pairing: ILocalSyncPairing): string {
  return `Could not reach the laptop at ${pairing.url}. Check that both are on the same Wi-Fi, and that "${PAIR_COMMAND}" or the Liftosaur MCP server runs on the laptop. If the laptop's address changed, pair again.`;
}

export function LocalSync_describeResponse(status: number, body: unknown): ILocalSyncOutcome {
  const fields = body != null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (status === 200) {
    const count = typeof fields.historyRecords === "number" ? fields.historyRecords : 0;
    const laptop = typeof fields.laptop === "string" ? fields.laptop : "the laptop";
    return { ok: true, message: `Sent ${count} workouts to ${laptop}.` };
  }
  if (status === 401) {
    return {
      ok: false,
      message: `The laptop did not accept this phone's pairing. Run "${PAIR_COMMAND}" on the laptop and scan the QR code again.`,
    };
  }
  const details = Array.isArray(fields.details) ? `\n\n${fields.details.join("\n")}` : "";
  const reason = typeof fields.error === "string" ? fields.error : `HTTP ${status}`;
  return { ok: false, message: `The laptop could not save the data: ${reason}${details}` };
}
