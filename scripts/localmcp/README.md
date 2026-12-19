# Local MCP server and phone-to-laptop sync

The Android app syncs a copy of its data to this laptop over Wi-Fi. A local MCP server works on that copy, so Claude or another MCP client can read workouts, programs and measurements, and can change them. Changes made on the laptop reach the phone only when you sync and tap Apply. Nothing goes through liftosaur.com.

It stands in for the hosted MCP server, which checks for a paid subscription on liftosaur.com. The local server runs 42 tools from the same code the hosted tools use. The REST API has no local version.

## Setup

Do this once per phone.

1. Install an APK built from the `local-android-premium` branch. The build steps are in the rebuild section below.
2. On the laptop, run `npm run local:pair` in the repo folder. It prints a QR code and waits for the phone.
3. Scan the QR code with the phone camera. The phone must be on the same Wi-Fi as the laptop.
4. The phone opens a page served by the laptop. Tap "Open in Liftosaur".
5. The app saves the laptop's address and asks to sync now. Tap OK.
6. The first time, macOS may ask whether `node` may accept incoming connections. Click Allow, or the phone cannot reach the laptop.

Register the MCP server with Claude Code once per laptop:

```sh
claude mcp add --scope user liftosaur-local -- /Users/mhamido/Documents/liftosaur/scripts/localmcp/run.sh server
```

It is already registered on this laptop in `~/.claude.json`. Remove it with `claude mcp remove liftosaur-local -s user`.

## Daily use

1. Start a Claude session. The MCP server starts with it and also listens for the phone on port 8765.
2. In the app, open Settings and tap "Sync with laptop". The laptop now has your latest data.
3. Ask Claude about your training, or ask it to change something: "add a deload week to my program", "fix the weight on Tuesday's bench".
4. Tap "Sync with laptop" again. If the laptop made changes, the phone lists what they will do. Tap Apply, Discard, or Cancel to decide later.

When no Claude session runs, `npm run local:pair` also answers the phone. The laptop copy changes only when the phone syncs or a write tool runs.

## Tools

Read tools:

- Data status: `get_local_data_status`. It reports when the phone last synced, what the copy holds, and the laptop changes the phone has not applied yet.
- History: `get_history` and `get_history_record`. They return Liftohistory text, newest workout first.
- Programs: `list_programs` and `get_program`. `get_program` accepts `current` as the id.
- Dashboards: `list_dashboards`, `get_dashboard` and `run_dashboard`.
- Measurements: `list_measurements` and `get_measurement`.
- Gyms, equipment and exercise settings: `list_gyms`, `list_equipment`, `get_equipment`, `list_exercise_data`, `get_exercise_data`, `list_custom_exercises` and `get_custom_exercise`.
- Program tools: `run_playground` and `get_program_stats`. They run a Liftoscript program against your settings and 1RMs.
- References: `get_liftoscript_reference`, `get_liftoscript_examples`, `get_program_design_guide`, `get_liftograph_reference`, `get_liftohistory_reference`, `list_builtin_programs`, `get_builtin_program` and `list_exercises`. These work before any data arrives.

Write tools change the laptop copy and add one entry to the list of changes waiting for the phone:

- Workouts: `create_history_record` and `update_history_record`.
- Programs: `create_program` and `update_program`.
- Dashboards: `create_dashboard` and `update_dashboard`.
- Measurements: `add_measurement` and `update_measurement`.
- Gyms and equipment: `create_gym`, `update_gym`, `update_equipment` and `create_custom_equipment`.
- Exercises: `create_custom_exercise`, `update_custom_exercise` and `set_exercise_data`.

Delete tools are left out. The phone's review dialog shows a removal as one line, which is too easy to approve by mistake. Friends tools are left out because they need other users' data from liftosaur.com.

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
      Dialog_confirm → Thunk_syncWithLaptop
```

A write tool on the laptop:

```
MCP client → stdin
  McpStdio_run → McpStdio_respond   newline-delimited JSON-RPC
    LocalTools_create → run         one call at a time, queued
      reference tools               McpReference_*, no data needed
      LocalStore_load               storage.json, re-read only when its mtime changes
      new LocalUserDao(copy)        the whole IStorage in memory
      McpToolExecutor_execute       the hosted code, with di.userDao = the LocalUserDao
        UserDao_for(di)             returns di.userDao instead of the DynamoDB UserDao
        applyStorageUpdate          stamps versions with device id "laptop"
        saveProgram, saveStat, …    write into the in-memory copy
      LocalStore_commitChange       storage.json, plus one entry in pending.json
```

Syncing from the phone:

```
Settings → "Sync with laptop"
  Thunk_syncWithLaptop              POST <url>/upload, Bearer token, body = state.storage
receiver
  LocalStore_receiveUpload
    Storage_get                     the app's own migrate + validate, 422 on failure
    backup                          backups/<time>.json, newest 20 kept
    phone.json                      the phone's copy as sent
    Storage_mergeStorage            only when changes wait: merges the upload into storage.json
  response                          { changes: { throughSeq, descriptions, storage } } when changes wait
phone
  LocalSync_parseOffer
  Storage_get                       validates the laptop's storage
  Storage_mergeStorage              phone storage + laptop storage, by field versions
  LaptopChangeSummary_describe      "New program: PPL", "Changed workout: 2026-01-03", …
  Dialog_choice                     Apply / Discard / Cancel
    Apply   → updateState("Merge laptop storage"), POST /applied?through=N with the merged storage
    Discard → POST /rejected        the laptop resets storage.json to phone.json
    Cancel  → nothing; the next sync offers the same changes
```

The pieces, in the order the fences use them:

- [pair.ts](pair.ts) builds the pairing URL from the first LAN address, preferring `en0`. [`Receiver_start`](receiver.ts) serves the pairing page and the `/upload`, `/applied` and `/rejected` endpoints. The page builds the app link from the `Host` header the phone used, so the saved address is one the phone can reach.
- [`LocalSync_parsePairingLink`](../../src/models/localSync.ts) rejects a laptop URL with a path, so a crafted link cannot send data to another endpoint. `handleLink` in [App.native.tsx](../../src/App.native.tsx) checks it before the liftosaur.com link handling. The intent filter for `com.liftosaur.www://local-sync` is in [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml).
- [`LocalTools_create`](localTools.ts) builds the tool list from the hosted [`mcpTools`](../../lambda/mcp/tools.ts), minus deletes and friends. It runs one call at a time, so two write tools never read the same copy.
- [`LocalUserDao`](localUserDao.ts) has the methods of the hosted `UserDao` that the tools call, backed by one in-memory `IStorage`. Like the hosted user row, the `user.storage` it hands to the tools leaves out history, programs, stats and dashboards. Those four change only through `saveHistoryRecord`, `saveProgram`, `saveStat`, `saveDashboard` and their delete twins.
- [`UserDao_for`](../../lambda/dao/userDao.ts) is the seam. The hosted write code calls it instead of `new UserDao(di)`. On the server `di.userDao` is unset, so nothing changes there.
- [`LocalStore_receiveUpload`, `LocalStore_commitChange`, `LocalStore_markApplied` and `LocalStore_rejectPending`](localStore.ts) own `~/.liftosaur-local`. Set `LIFTOSAUR_LOCAL_DIR` to use another folder.
- [`Thunk_syncWithLaptop`](../../src/ducks/localSyncThunks.ts) does the network calls, the merge and the dialogs. [`LaptopChangeSummary_describe`](../../src/models/laptopChangeSummary.ts) turns the difference between the phone's storage and the merged storage into the dialog lines. [localSyncPairingStore.native.ts](../../src/utils/localSyncPairingStore.native.ts) keeps the token in MMKV, outside `IStorage`, because `IStorage` syncs to liftosaur.com. The menu item sits under "Import / Export" in [screenSettings.tsx](../../src/components/screenSettings.tsx), on Android only.
- [server.ts](server.ts) starts the receiver and the MCP loop. [run.sh](run.sh) is the command MCP clients start.

## Data and security

- The folder `~/.liftosaur-local` holds:
  - `storage.json`, the laptop copy the tools work on.
  - `phone.json`, the phone's data as last sent or applied.
  - `pending.json`, the laptop changes the phone has not applied.
  - `backups/`, the last 20 uploads from the phone.
  - `config.json`, the pairing token and port.
- All files are mode 0600 and the folder is 0700.
- The token is 32 hex characters from `crypto.randomBytes`. Anyone on the Wi-Fi without it gets a 401.
- The traffic is plain HTTP. Anyone on the same network can read the data in transit. Sync on a home network, not public Wi-Fi.
- To make the app accept plain HTTP, [network_security_config.xml](../../android/app/src/main/res/xml/network_security_config.xml) allows it for every host. The app's own servers all use https, so this only affects the laptop.
- To revoke a paired phone, delete `config.json`. The next `npm run local:pair` creates a new token, and the old phone gets a 401 until it pairs again.

## Tests

The repo's mocha and ESLint do not run on Node 26, so use the Node 22 that Homebrew installed next to it:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TS_NODE_TRANSPILE_ONLY=1 npx mocha -r ./scripts/localmcp/nodeCompat.js -r ts-node/register --timeout 0 test/localSync.test.ts test/localStore.test.ts test/localTools.test.ts
```

- [localTools.test.ts](../../test/localTools.test.ts) covers the read tools, the refusal of deletes and friends, write tools that commit one pending change, and a merge that keeps a workout the phone logged while a laptop change waited.
- [localStore.test.ts](../../test/localStore.test.ts) covers the upload, the offer, apply and discard, in a temporary folder.
- [localSync.test.ts](../../test/localSync.test.ts) covers pairing links, offer parsing, the messages the phone shows, and `LaptopChangeSummary_describe`.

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
- **The merge needs version stamps on both sides.** `Storage_mergeStorage` picks each field by its version stamp. The phone stamps every change, and the hosted `applyStorageUpdate` stamps laptop changes with device id `laptop`. A hand-edited `storage.json` has no new stamps, so the phone's values replace it at the next merge.
- **The reference tools are not in the executor.** The hosted handler answers them before it calls `McpToolExecutor_execute`, so the executor returns "Unknown tool" for them. `LocalTools_create` answers them itself.
- **The hosted history tools throw on a bad date.** `ApiV1_getHistory` calls `toISOString` on an invalid date. On the server the router turns that into a 500. `LocalTools_create` catches it and returns an `internal_error` with the message.
- **Type checks and ESLint on an 8 GB laptop.** A full `tsc --noEmit -p .` needs more than the default heap, and an 8 GB heap froze this laptop. Type-check a small tsconfig that lists only the changed files, with `NODE_OPTIONS=--max-old-space-size=3072`. That config leaves out NativeWind's global types, so ignore `className` errors in `.tsx` files. ESLint fits in the same 3 GB.

## Debugging map

- The phone says it could not reach the laptop. Check, in order: the receiver runs (a Claude session with the MCP server, or `npm run local:pair`); both devices are on the same Wi-Fi; macOS allowed incoming connections for `node`; the laptop's IP address did not change. If the IP changed, pair again.
- The phone says the laptop did not accept the pairing. `config.json` has a new token. Run `npm run local:pair` and scan again.
- The phone says the laptop could not save the data. `Storage_get` rejected the upload, and the message lists the first five validation errors. The laptop and phone may be on different app versions, so pull the same branch on both and rebuild.
- The phone says "The laptop did not confirm" after Apply. The phone has the changes, but `/applied` failed. The next sync offers the same changes, finds nothing new, and clears the laptop's list.
- The phone keeps offering changes you already applied. Check `pending.json`. Discard on the phone resets the laptop copy to `phone.json`.
- A laptop change disappeared after a sync. Someone edited `storage.json` by hand, without version stamps. Make the change with a write tool instead.
- `npm run local:pair` says port 8765 is in use. A running MCP server already answers the phone, so scanning still works. To use another port, change `port` in `config.json` and pair again.
- A tool returns `no_local_data`. No copy exists yet in `~/.liftosaur-local`. Sync from the phone. You can also save a JSON export from Settings → "Export data to JSON file" as `storage.json` in that folder.
- A tool fails with "Local mode has no server service di.…". A hosted tool reached a service other than `userDao` or `log`. Add the method to [`LocalUserDao`](localUserDao.ts), or route that call through `UserDao_for`.
- A tool fails with "… is not a function". The hosted code called a `UserDao` method that [`LocalUserDao`](localUserDao.ts) lacks. Add it there.
- The MCP client shows the server as failed. Run `scripts/localmcp/run.sh server` in a terminal. It logs to stderr, and stdout carries only protocol messages.
