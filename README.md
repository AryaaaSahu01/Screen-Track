# Track My Screen

I built a local-first screen timelapse recorder, with encrypted files and an optional company upload. An hour at my desk shouldn't need an hour of playback.

## The quick tour

- **Fast:** one sample per active second, played at 30 fps. Sixty accepted samples make two seconds of video.
- **Screenshots:** one sample every 30 active seconds, with a half-second hold per accepted image.
- **Both:** two videos from one shared source and clock.
- Pause/Resume, Stop, source-aspect-ratio preservation and quality controls.
- Browser-local FFmpeg encoding, encrypted local saves, interrupted-session recovery and local playback.
- A required default save folder, plus an override for a single recording.
- An explicit Upload action for company recordings, with durable retries and resumable encrypted uploads.
- Recording history, a calendar, scoped totals and light/dark/system themes.
- Personal/business workspaces, invitations, People, Settings and server-enforced roles.
- Existing-account Keycloak sign-in and MFA; owner-only company-media deletion with fresh MFA.

I save the encrypted final files locally before uploading. Personal recordings stay local by default. A failed upload doesn't throw away the local copy.

## What's under the hood

- **UI:** React, TypeScript, Vite and plain CSS.
- **Recorder:** browser capture APIs, browser-native storage and single-thread FFmpeg WASM.
- **API:** Go, PostgreSQL 17, pgx and sqlc.
- **Background jobs:** River and private local disk storage.
- **Identity:** Keycloak through OIDC.

The backend stores ciphertext for new recordings. Native ffprobe remains for legacy plaintext files; I don't decrypt new recordings on the server.

## Run it on your machine

I use Windows PowerShell, Node.js 24 and Docker Desktop with Linux containers. Desktop Chrome or Edge is the main recording target.

### First-time preparation

Run these from the repository root. This step downloads the declared packages and pinned container resources, so it needs a connection.

```powershell
Push-Location web
npm ci
Pop-Location

docker pull postgres:17.12-bookworm
docker pull quay.io/keycloak/keycloak:26.8.2
docker build --target native-probe -t screen-track-validation-native:local ./server

docker volume create screen-track-media-gomod
$serverSource = (Resolve-Path ./server).Path
docker run --rm --mount "type=bind,source=$serverSource,target=/src,readonly" --mount "type=volume,source=screen-track-media-gomod,target=/go/pkg/mod" --workdir /src --env GOTOOLCHAIN=local screen-track-validation-native:local go mod download
```

The native-probe image uses the pinned Go/Debian build and ffprobe from [server/Dockerfile](server/Dockerfile). It doesn't install a native FFmpeg encoder. The current image recipe targets Linux amd64.

### Start a new local pilot

Only use `init` for a **new** pilot. If `server/.env.pilot` or the pilot volumes already exist, skip it and use `start` or `restart`.

```powershell
./server/scripts/pilot.ps1 -Action init
./server/scripts/pilot.ps1 -Action start
./server/scripts/pilot.ps1 -Action status
```

- App: [localhost:8080](http://localhost:8080)
- Identity provider: [localhost:8280](http://localhost:8280)
- Readiness: [localhost:8080/ready](http://localhost:8080/ready)

The launcher builds the frontend and Go binaries, provisions the database roles, applies migrations and starts the API, worker and private media store.

For an existing pilot, I keep its matching credentials, database, provider state and media directory. A new realm isn't a recovery shortcut for old accounts or encryption keys.

### Sign in and try a recording

1. Open the app and choose **Sign in**.
2. Use a generated local development account: `owner` or `member`. Their passwords are in the private `server/.env.pilot` file; I don't publish them here.
3. Complete any required authenticator step in Keycloak.
4. Pick a workspace, mode, quality and destination, then choose **Start recording**.
5. Grant screen access, try Pause/Resume, then Stop. Both needs more than 30 active seconds to include a screenshot sample.
6. Wait for local finalization, then play the saved output. For an admitted company recording, choose Upload after the encrypted final is saved.

Company upload also needs an enrolled device signing key and any required identity confirmation. Merely signing in doesn't restore a lost device key.

Before a new recording, I choose a writable folder in Chrome or Edge. The app remembers it for later sessions and saves encrypted outputs there automatically. If access expires, I grant it again; there’s no silent browser-storage fallback. Older browser-private recordings stay where they are.

I keep the browser profile and keys: the folder alone cannot recover recordings after those keys are lost.

### Restart, stop or switch to development

```powershell
./server/scripts/pilot.ps1 -Action restart
./server/scripts/pilot.ps1 -Action stop
```

These retain the pilot's volumes and credentials. I don't delete volumes to fix startup errors.

For Vite development with the same real backend:

```powershell
./server/scripts/pilot.ps1 -Action dev
```

Open [localhost:5173](http://localhost:5173). Ctrl+C stops Vite; use the stop command above for the pilot services. I switch modes between sessions, never during capture or sign-in.

### Check my changes

From `web/`:

```powershell
npm run check
npm audit --audit-level=high
```

The first command runs lint, tests, type checking and a production build. Backend integration checks need isolated PostgreSQL owner/app/worker connections, the native-probe environment and the real backup/restore coordinator. I keep that setup in [CI](.github/workflows/ci.yml) and [test-media-backend.sh](server/scripts/test-media-backend.sh); skipped database suites don't count as a pass.

## What still needs work

- **New-account access:** email/Google initiation and provider-session revocation are implemented behind default-off gates. Actual signup, verification and password reset still need private Keycloak/SMTP/OAuth setup and live checks. Until then, signup stays an inert preview; I don’t claim account creation or email delivery.
- **Account theme:** the shared provider theme is prepared; selecting it on the retained realm and checking every enabled provider screen is still pending.
- **Provider-driven logout:** app logout works, but provider logout/revocation isn't fully connected to application-session invalidation yet.
- **More than one device or recipient:** key distribution/recovery and team decryption are unfinished. Workspace membership alone doesn't supply a decryption key.
- **Collaboration:** comments, approvals, personal sharing and business exports are unfinished.
- **Native acceptance:** some Edge picker and folder revoke/regrant/reopen checks remain open. Folder behavior depends on browser support and permission.
- **Offline company work:** lease expiry keeps the old file and starts a distinct recording. Stopped admission still needs current authorization and quota; I don't promise every offline recording will be accepted.
- **Scale and release:** billing, production/cloud deployment and maximum-capacity certification are unfinished. My short recording tests aren't a capacity guarantee.

Encoding and local storage also have practical browser limits. If permission, storage or encoding fails, I preserve committed local data and show the recovery/error state rather than pretending the save succeeded.

## A peek inside

I captured the built UI in isolated demo sessions. No real account details, company data or recording content are shown; empty history is intentional. These images show the interface, not proof of real signup or native capture permission.

### Pick a session

![Overview with recording setup, a personal workspace and an empty calendar](screenshots/overview.png)

### Find a recording

![Recording history with local search and an empty personal workspace](screenshots/recordings.png)

### Come back to an account

![Dark account-entry screen with Sign in and Create account actions](screenshots/account-entry.png)

### Signup, clearly labelled

![Disabled email registration preview with its unavailable status](screenshots/signup-preview.png)

## Credit where it's due

- I reused the existing [Keycloak](https://www.keycloak.org/) and [PatternFly](https://www.patternfly.org/) account foundations, including the geometric background. [Asset provenance and hashes](web/public/licenses/AccountAssets.txt) and the [Keycloak license](web/public/licenses/Keycloak.txt) are included.
- The account fonts come from [Red Hat's open-source fonts](https://github.com/RedHatOfficial/RedHatFont), with the [SIL OFL notice](web/public/licenses/RedHatFont.txt).
- The password-eye glyph comes from [Font Awesome Free](https://fontawesome.com/), with its [license notice](web/public/licenses/FontAwesome.txt).
- Browser encoding uses [FFmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) and [FFmpeg](https://ffmpeg.org/). I kept the [upstream licenses, GPL core details and linked-library notices](web/public/licenses/README.txt) with the self-hosted assets.
- I used [LoopIt's README](https://github.com/rishabhkr2307/LoopIt) as a structure reference. The screenshots here are captures of this app; I didn't use stock dashboard images.

## Where I used AI

- I used OpenAI Codex for substantial implementation assistance across the React/Go app: API and SQL work, workspace permissions, recorder timing, encrypted storage/uploads, background jobs and recovery.
- I worked with it on debugging, regression tests, browser automation, CI/build issues and local runtime checks. I kept controlled fixtures separate from real-provider and native-permission results.
- I also used it for UI refinements, documentation, this README and sanitized screenshot preparation. Known gaps are listed above; AI assistance doesn't turn untested behavior into a verified feature.
