# Safecake

Safecake is a focused Safenet staking web app. It keeps protocol reads, validator discovery, transaction planning, Safe Transaction Builder export, and wallet signing in one standalone Vite project.

## Development

```bash
pnpm install
pnpm dev
pnpm check
pnpm test
pnpm build
```

The dev server defaults to `http://localhost:5175`.

## Environment

```bash
VITE_RPC_URL=
VITE_SAFECAKE_TEST_MODE=false
VITE_SAFECAKE_TEST_ADDRESS=
```

`VITE_RPC_URL` is optional; the app falls back to bundled public Ethereum RPC endpoints. Test mode is only for local UI QA.

## Scope

- Web-only Safenet staking interface
- No CLI mode
- No package workspace split
- Core protocol code lives in `src/core`
- Product/web helpers live in `src/product`
