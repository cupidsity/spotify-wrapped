# Wrapped, extended

Turns a Spotify or Apple Music data download into an animated digital receipt of your year in music. It shows the stats Wrapped doesn't: listening by hour, your most-skipped songs, the song you ghosted, your longest session, saved songs you never played, and the listening Wrapped didn't count (after Nov 15).

Works with Spotify and Apple Music downloads. Everything runs in your browser: your files are never uploaded, and nothing is saved. The deployed site counts anonymous page views with Cloudflare Web Analytics (no cookies), and each printed receipt sends an empty +1 to the content dashboard; neither ever sees anything from your files. If something breaks, the page sends an anonymous error report to its own `/api/report` (error type, where in the code, and file/column names if a download didn't match; never songs, times, searches or the error's text), stored in Cloudflare R2. Read them with `npm run errors`.

## Run it

It's a static page with no build step. Serve the folder and open it:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

ES modules don't load from `file://`, so open it through a server, not by double-clicking.

To run it the way it's deployed — the Cloudflare Worker serving the built site plus the `/api/report` endpoint backed by R2 — use `npm run dev` (or `just dev`), then open the URL wrangler prints. Set up `.env` first (`cp .env.example .env`); see **Deploy** below.

It starts with made-up sample data. To use your own data, tap **Use my data** (or drop the file on the receipt) and pick the downloaded `.zip` from either service. You can also select the extracted Spotify `.json` files or the Apple Music Play Activity `.csv` file.

Tap any section of the receipt to tear it off and open a slip with more detail. Back on the receipt, the pieces you opened stay torn off. Sections with nothing to show (no unplayed searches, nothing hidden) are left off the receipt.

Printing and tearing make sounds, synthesized in the browser with Web Audio (`src/sound.js`, no audio files). Browsers only allow sound after a tap, so the first automatic print is silent.

## Getting your data

- **Spotify:** Go to Account → Privacy settings → Download your data, and request **Account data**. It takes up to about 5 days. Extended streaming history takes longer, and is supported too.
- **Apple Music:** Sign in at [Apple's Data and Privacy page](https://privacy.apple.com/), choose **Get a copy of your data**, and select the Apple Media Services data. When it is ready, open the downloaded ZIP in Wrapped, extended. The importer can find `Apple Music Play Activity.csv` inside the nested `Apple_Media_Services.zip`; manual extraction is optional. To try the flow without requesting real data, use the [synthetic Apple sample](samples/sample_apple_data.zip).

## What it reads

Only these files are opened. Every other file in the download is skipped unread.

| File | Fields used |
|---|---|
| `StreamingHistory_music_*.json` | `endTime`, `artistName`, `trackName`, `msPlayed` |
| `Streaming_History_Audio_*.json` (extended) | `ts`, `ms_played`, track, artist and album names, `skipped` |
| `SearchQueries.json` | `searchTime`, `searchQuery` |
| `YourLibrary.json` | track and artist names |
| `Playlist*.json` | playlist name, last modified date, track and artist names |
| `Inferences.json` | the inference labels |
| `Apple Music Play Activity.csv` | `Event Type`, `Song Name`, `Content Name`, `Artist Name`, `Container Artist Name`, `Play Duration Milliseconds`, `Event Start Timestamp`, `Event End Timestamp`, `End Reason Type`, `Media Type` |

The extended history also has IP address, country and device fields. The code never reads them.

## Layout

```
index.html        page and styles
src/stats.js      all the stat calculations (pure functions)
src/load.js       reads the zip / json files, allowlisted files and fields only
src/sample.js     made-up listening year for testing and demos
src/receipt.js    turns stats into receipt sections (summary + detail) and HTML
src/sound.js      printer, tear and swish sounds (Web Audio)
src/main.js       printing, tearing, the slip view, data loading
tests/            node tests for the stats
docs/progress.md  build log
```

## Tests

```sh
node --test
```

## Deploy (Cloudflare)

The site is a Cloudflare Worker: the Worker handles `POST /api/report` (storing
anonymous error reports in the R2 bucket), and everything else is served from the
static build in `dist/`. Config lives in `wrangler.jsonc`. The domain is
`spotifywrappedextended.dev`.

First-time setup:

```sh
just install                 # npm install
just bucket                  # create the R2 bucket (one-time)
cp .env.example .env         # then fill in the shared values (R2 token, WATCHDOG_WEBHOOK_URL, …)
just secret                  # push WATCHDOG_WEBHOOK_URL from .env to the Worker as a secret
```

Local dev and deploy:

```sh
just dev                     # build + wrangler dev (Worker + assets + local R2)
just deploy                  # build + wrangler deploy
just errors                  # list reports the live site has collected (or: just errors 2026-12-20)
```

Deploys use your `wrangler login` OAuth (or CI with the `CLOUDFLARE_API_TOKEN` repo secret).

## Definitions

- **Play**: at least 30 seconds listened.
- **Skip**: under 30 seconds, or marked skipped in extended history.
- **Session**: plays with less than 10 minutes between one ending and the next starting.
- **Times**: Spotify stores them in UTC. The page converts them to the time zone you pick.
