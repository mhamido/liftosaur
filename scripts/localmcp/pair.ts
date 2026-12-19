import * as QRCode from "qrcode";
import { LocalStore_config, LocalStore_dir } from "./localStore";
import { Receiver_lanAddresses, Receiver_start } from "./receiver";

async function main(): Promise<void> {
  const config = LocalStore_config();
  const addresses = Receiver_lanAddresses();
  if (addresses.length === 0) {
    console.error("No network address found. Connect this laptop to the same Wi-Fi as the phone.");
    process.exit(1);
  }
  const server = await Receiver_start(config, {
    log: (message) => console.log(message),
    onUpload: (snapshot) => console.log(`Saved to ${snapshot.path}. Your MCP client can read it now.`),
  });
  const pairUrl = `http://${addresses[0]}:${config.port}/pair?token=${config.token}`;
  console.log(await QRCode.toString(pairUrl, { type: "terminal", small: true }));
  console.log("Scan this with the phone camera. The phone must be on the same Wi-Fi as this laptop.");
  console.log(`Or open on the phone: ${pairUrl}`);
  if (addresses.length > 1) {
    console.log(`Other addresses of this laptop: ${addresses.slice(1).join(", ")}`);
  }
  console.log(`Data folder: ${LocalStore_dir}`);
  if (server == null) {
    console.log("Uploads go to the receiver that already runs on this port.");
    return;
  }
  console.log("Waiting for uploads. Press Ctrl-C to stop.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
