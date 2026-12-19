# Local MCP server and phone-to-laptop sync

The Android app sends a copy of its data to this laptop over Wi-Fi. A local MCP server reads that copy, so Claude or another MCP client can answer questions about workouts, programs and measurements. Nothing on the laptop can change the phone's data, and nothing goes through liftosaur.com.

It stands in for the hosted MCP server, which checks for a paid subscription on liftosaur.com. The local server answers 27 read-only tools from the same code the hosted tools use. The REST API has no local version.

## Setup

Do this once per phone.

1. Install an APK built from the `local-android-premium` branch. The build steps are in the rebuild section below.
2. On the laptop, run `npm run local:pair` in the repo folder. It prints a QR code and waits for uploads.
3. Scan the QR code with the phone camera. The phone must be on the same Wi-Fi as the laptop.
4. The phone opens a page served by the laptop. Tap "Open in Liftosaur".
5. The app saves the laptop's address and asks to send data now. Tap OK.
6. The first time, macOS may ask whether `node` may accept incoming connections. Click Allow, or the phone cannot reach the laptop.

Register the MCP server with Claude Code once per laptop:

```sh
claude mcp add --scope user liftosaur-local -- /Users/mhamido/Documents/liftosaur/scripts/localmcp/run.sh server
```

It is already registered on this laptop in `~/.claude.json`. Remove it with `claude mcp remove liftosaur-local -s user`.

## Daily use

1. Start a Claude session. The MCP server starts with it and also listens for uploads on port 8765.
2. In the app, open Settings and tap "Send data to laptop". The app shows how many workouts the laptop received.
3. Ask Claude about your training. It calls `get_local_data_status` to see how old the copy is.

When no Claude session runs, `npm run local:pair` also receives uploads. The copy on the laptop only changes when you send again.

## Tools

All tools are read-only. Write tools such as `create_program` or `delete_history_record` are not offered.

- Data status: `get_local_data_status`. It reports when the copy arrived and how many workouts, programs and dashboards it holds.
- History: `get_history` and `get_history_record`. They return Liftohistory text, newest workout first.
- Programs: `list_programs` and `get_program`. `get_program` accepts `current` as the id.
- Dashboards: `list_dashboards`, `get_dashboard` and `run_dashboard`.
- Measurements: `list_measurements` and `get_measurement`.
- Gyms, equipment and exercise settings: `list_gyms`, `list_equipment`, `get_equipment`, `list_exercise_data`, `get_exercise_data`, `list_custom_exercises` and `get_custom_exercise`.
- Program tools: `run_playground` and `get_program_stats`. They run a Liftoscript program against your settings and 1RMs.
- References: `get_liftoscript_reference`, `get_liftoscript_examples`, `get_program_design_guide`, `get_liftograph_reference`, `get_liftohistory_reference`, `list_builtin_programs`, `get_builtin_program` and `list_exercises`. These work before any data arrives.

## How it runs

Pairing, once:

```
npm run local:pair
  main                              pair.ts: prints QR for http://<laptop IP>:8765/pair?token=…
  Receiver_start                    serves the pairing page
phone camera → GET /pair?token=…    page links to com.liftosaur.www://local-sync?url=…&token=…
tap "Open in Liftosaur"
  handleLink                        App.native.tsx
    LocalSync_parsePairingLink      accepts only http://host:port and a 32-hex-char token
    Thunk_pairWithLaptop
      LocalSyncPairingStore_set     MMKV "liftosaur.localsync", never synced
      Dialog_confirm → Thunk_sendToLaptop
```

Sending, each time:

```
Settings → "Send data to laptop"
  Thunk_sendToLaptop                POST <url>/upload, Authorization: Bearer <token>, body = state.storage
receiver
  tokenMatches                      constant-time compare, 401 on mismatch
  readBody                          rejects bodies over 200 MB
  LocalStore_save
    Storage_get                     the app's own migrate + validate, 422 on failure
    writeAtomic                     ~/.liftosaur-local/storage.json, mode 0600
  LocalSync_describeResponse        phone shows "Sent N workouts to <laptop>"
```

Answering a tool call:

```
MCP client → stdin
  McpStdio_run → McpStdio_respond   newline-delimited JSON-RPC
    LocalReadTools_execute
      reference tools               McpReference_*, no data needed
      LocalStore_load               re-reads storage.json only when its mtime changes
      snapshot tools                history, programs, dashboards, measurements from the copy
      user-only tools               McpToolExecutor_execute with a database stub that throws
    toolCallBody                    same text, structuredContent and hints as the hosted handler
```

The pieces, in the order the fences use them:

- [pair.ts](pair.ts) builds the pairing URL from the first LAN address, preferring `en0`. [`Receiver_start`](receiver.ts) serves the pairing page and uploads. The page builds the app link from the `Host` header the phone used, so the saved address is one the phone can reach.
- [`LocalSync_parsePairingLink`](../../src/models/localSync.ts) rejects a laptop URL with a path, so a crafted link cannot send uploads to another endpoint. `handleLink` in [App.native.tsx](../../src/App.native.tsx) checks it before the liftosaur.com link handling. The intent filter for `com.liftosaur.www://local-sync` is in [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml).
- [`Thunk_pairWithLaptop` and `Thunk_sendToLaptop`](../../src/ducks/localSyncThunks.ts) do the network call and dialogs. [localSyncPairingStore.native.ts](../../src/utils/localSyncPairingStore.native.ts) keeps the token in MMKV, outside `IStorage`, because `IStorage` syncs to liftosaur.com. The menu item sits under "Import / Export" in [screenSettings.tsx](../../src/components/screenSettings.tsx), on Android only.
- [`LocalStore_save` and `LocalStore_load`](localStore.ts) own `~/.liftosaur-local`. Set `LIFTOSAUR_LOCAL_DIR` to use another folder.
- [`McpStdio_respond`](mcpStdio.ts) answers `initialize`, `ping`, `tools/list` and `tools/call`. It takes tool definitions from the hosted server's [`mcpTools`](../../lambda/mcp/tools.ts), filtered to the local set.
- [`LocalReadTools_execute`](localReadTools.ts) routes each tool. Snapshot tools mirror the hosted `ApiV1_*` reads, with the same paging, sort order and formatters. The measurement formatters come from [apiv1Measurements.ts](../../lambda/utils/apiv1Measurements.ts). User-only tools go to the hosted [`McpToolExecutor_execute`](../../lambda/mcp/executor.ts) unchanged.
- [server.ts](server.ts) starts the receiver and the MCP loop. [run.sh](run.sh) is the command MCP clients start.

## Data and security

- The laptop copy is `~/.liftosaur-local/storage.json`. The pairing token and port are in `~/.liftosaur-local/config.json`. Both files are mode 0600 and the folder is 0700.
- The token is 32 hex characters from `crypto.randomBytes`. Anyone on the Wi-Fi without it gets a 401.
- The upload is plain HTTP. Anyone on the same network can read the data in transit. Send from a home network, not public Wi-Fi.
- To make the app accept plain HTTP, [network_security_config.xml](../../android/app/src/main/res/xml/network_security_config.xml) allows it for every host. The app's own servers all use https, so this only affects the laptop upload.
- To revoke a paired phone, delete `config.json`. The next `npm run local:pair` creates a new token, and the old phone gets a 401 until it pairs again.

## Tests

The repo's mocha and ESLint do not run on Node 26, so use the Node 22 that Homebrew installed next to it:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TS_NODE_TRANSPILE_ONLY=1 node node_modules/.bin/mocha -r ts-node/register --timeout 0 test/localSync.test.ts test/localReadTools.test.ts
```

- [localReadTools.test.ts](../../test/localReadTools.test.ts) covers history paging and date ranges, measurements, the playground through the hosted executor, the missing-data message and the refusal of write tools.
- [localSync.test.ts](../../test/localSync.test.ts) covers pairing link parsing and the messages the phone shows.

## Rebuilding the APK

App-side changes need a new APK. The generators must run first, because Gradle bundles their output but does not run them. From the repo root:

```sh
npm run build:theme && npm run build:markdown && npm run build:programs && npm run build:exercises
cd android && JAVA_HOME=~/.sdkman/candidates/java/17.0.21.0+9-tem ANDROID_HOME=/opt/homebrew/share/android-commandlinetools DISABLE_OTA=true NODE_ENV=production ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. It is signed with `~/.android/liftosaur-local.keystore`. Keep that file, because Android installs an update only when the signature matches.

## Scar tissue

- **Node 26 and `SlowBuffer`.** `lambda/dao/userDao.ts` imports `jsonwebtoken`, whose `buffer-equal-constant-time` dependency reads `buffer.SlowBuffer` when it loads. Node 26 no longer has it, so the import throws. [nodeCompat.js](nodeCompat.js) sets it to `Buffer` before anything loads. The local server never verifies a JWT.
- **ts-node finds the wrong tsconfig.** ts-node looks for `tsconfig.json` from the script's folder. The repo's config loads `register-rn-web.js`, which maps `react-native` to `react-native-web` so server code can import app modules. [run.sh](run.sh) changes to the repo root, so it works from any working directory an MCP client uses.
- **React Native forces `usesCleartextTraffic=false` on release builds.** The React Native Gradle plugin sets it in `finalizeDsl`, after `build.gradle` runs, so a manifest placeholder override does not stick. A network security config takes priority over that attribute on Android 7 and later.
- **History order.** The hosted `getHistoryByUserId` queries DynamoDB with `scanIndexForward: false`, so pages are newest id first and the cursor means "ids below this". A date range is inclusive at both ends when `endDate` is given, and exclusive at the start when it is not. The local `getHistory` copies both.
- **ESLint runs out of memory.** Typed linting loads the whole project and needs more than the 2 GB default heap. Run it with `NODE_OPTIONS=--max-old-space-size=8192` on Node 22.

## Debugging map

- The phone says it could not reach the laptop. Check, in order: the receiver runs (a Claude session with the MCP server, or `npm run local:pair`); both devices are on the same Wi-Fi; macOS allowed incoming connections for `node`; the laptop's IP address did not change. If the IP changed, pair again.
- The phone says the laptop did not accept the pairing. `config.json` has a new token. Run `npm run local:pair` and scan again.
- The phone says the laptop could not save the data. `Storage_get` rejected the upload, and the message lists the first five validation errors. The laptop and phone may be on different app versions, so pull the same branch on both and rebuild.
- `npm run local:pair` says port 8765 is in use. A running MCP server already receives uploads, so scanning still works. To use another port, change `port` in `config.json` and pair again.
- A tool returns `no_local_data`. No copy exists yet in `~/.liftosaur-local`. Send from the phone. You can also save a JSON export from Settings → "Export data to JSON file" as `storage.json` in that folder.
- The MCP client shows the server as failed. Run `scripts/localmcp/run.sh server` in a terminal. It logs to stderr, and stdout carries only protocol messages.
- A tool throws "Local mode has no server database". A tool in the user-only set reached a database call in the hosted code. Move it to the snapshot tools in [`LocalReadTools_execute`](localReadTools.ts) with a local implementation.
