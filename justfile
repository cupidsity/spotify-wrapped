# Wrapped, extended — task runner
# Usage: `just <recipe>` (run `just` with no args to list)

set shell := ["bash", "-cu"]

# List available recipes
default:
    @just --list

# Install dependencies
install:
    npm install

# Build the static site into dist/ (esbuild bundle + fingerprint)
build:
    npm run build

# Build, then run the Worker + static assets locally (wrangler dev)
dev:
    npm run dev

# Run the stats tests
test:
    npm test

# Build and deploy the Worker + assets to Cloudflare
deploy:
    npm run deploy

# List the error reports the live site has collected (reads R2; needs .env)
errors *ARGS:
    npm run errors -- {{ARGS}}

# Create the R2 bucket that stores error reports (one-time)
bucket:
    npx wrangler r2 bucket create wrapped-extended-reports

# Set the watchdog webhook as a Worker secret (reads it from .env, no trailing newline)
secret:
    grep -E '^WATCHDOG_WEBHOOK_URL=' .env | cut -d= -f2- | tr -d '\n' | npx wrangler secret put WATCHDOG_WEBHOOK_URL

# Regenerate Worker TypeScript types from wrangler.jsonc
typegen:
    npm run cf-typegen

# Remove build output and installed deps
clean:
    rm -rf dist node_modules .wrangler
