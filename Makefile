# Every target has an npm equivalent for Windows users: `npm run <target>`
# (run `npm ci` once first; make does that for you).

NPM_STAMP := node_modules/.package-lock.json

.PHONY: help install check test lint build setup dev demo e2e relayer cctp offramp zk clean

help:
	@echo "make check   verify toolchain versions and testnet reachability"
	@echo "make test    contract tests, TypeScript typecheck, vitest (no network)"
	@echo "make lint    cargo fmt --check and clippy -D warnings"
	@echo "make build   build both contract Wasms and the web app"
	@echo "make setup   fresh testnet deployment: keys, TUSD, fx_oracle, care_program, roles"
	@echo "make dev     build the web app and serve console + relayer on :8787"
	@echo "make demo    fresh deployment + headless end-to-end checks, about 8 min (software cards)"
	@echo "make e2e     browser test with a virtual authenticator (needs make dev running)"
	@echo "make relayer start an OpenZeppelin Relayer in Docker that pays fees (optional)"
	@echo "make cctp    USDC from Arc testnet to a grant address with Circle CCTP, then a paid visit (optional)"
	@echo "make offramp A kader cashes out a USDC visit payment at Stellar's test anchor, SEP-24 (optional, simulated payout)"
	@echo "make zk      privacy mode: a batch of visits paid against one RISC Zero proof (optional, needs rzup and Docker)"

$(NPM_STAMP): package.json package-lock.json app/package.json web/package.json
	npm ci
	@touch $@

install: $(NPM_STAMP)

check: $(NPM_STAMP)
	npm run check

test: $(NPM_STAMP)
	npm test

lint:
	npm run lint:contract

build: $(NPM_STAMP)
	npm run build:contract
	npm run build:web

setup: $(NPM_STAMP)
	npm run setup

dev: $(NPM_STAMP)
	npm run dev

demo: $(NPM_STAMP)
	npm run demo

relayer: $(NPM_STAMP)
	npm run relayer

cctp: $(NPM_STAMP)
	npm run cctp

offramp: $(NPM_STAMP)
	npx playwright install chromium-headless-shell
	npm run offramp

zk: build
	npm run zk

e2e: $(NPM_STAMP)
	npx playwright install chromium-headless-shell
	npm run e2e

clean:
	cargo clean
	rm -rf web/dist
