# Authentication

Authenticating to Proton is not straightforward: different flows depending on user settings (2FA, hardware keys), CAPTCHA challenges, and auth tokens not having the necessary scopes. The good news is you only have to log in once; after that, secrets are securely saved in an encrypted vault and tokens are refreshed automatically.

## Security

**Passwords are never logged or stored.** They are used only during the authentication handshake and immediately discarded.

**Tokens are encrypted at rest.** All authentication data (access tokens, refresh tokens, key passwords) is stored in an AES-256-GCM encrypted vault (`sessions/vault.enc`). The encryption key is stored separately in your OS keychain (Linux: Secret Service/GNOME Keyring, macOS: Keychain, Windows: Credential Manager) or in a Docker secret file for headless environments. If there is no keychain and `auth.vault.keyFilePath` is missing, the first `/auth` login writes a 32-byte file there (mode 0600). Docker Compose still expects `secrets/lumo-vault-key` on the host because it mounts that path.

## Quick Start

```bash
lumo_box auth
# Opens /auth. Use Start Proton sign-in (any device).
# Fallbacks: lumo_box auth session-fork | lumo_box auth login-captcha
```

After successful authentication, `config.yaml` is updated with your selected method.

---

## Proton sign-in (`/auth`)

The `/auth` page starts a Proton desktop sign-in: lumo_box creates a session fork on Proton's API (trying `lumo.proton.me/api` with app `lumo`, then `mail.proton.me/api` with `proton-lumo`), shows the `account.proton.me/desktop/login` URL — open it on any device (phone is fine) and approve. While you wait, lumo_box polls the fork; on approval it decrypts the payload (AES-256-GCM) and writes the vault. The pending fork expires after **10 minutes** — just start over if it lapses.

Tokens from the mail endpoint are Drive-scoped: chat works, `lumo.proton.me` history does not, and lumo_box generates local sync keys if the Proton keys are missing. If sync keys ARE present (Lumo-scoped fork), conversations sync to `lumo.proton.me` under `conversations.enableSync: true`.

`GET /auth`, `POST /auth/sign-in/*`, and `POST /auth/logout` do not need an API key. After a successful sign-in the page shows **Lumo API Ready** and **lumo.proton.me** On / Off / Unavailable (capability × `conversations.enableSync`). Settings is `/config`. **Log out** signs out and leaves the server running so you can switch accounts.

### Limitations

- **Drive-scoped forks** (mail endpoint): no Proton chat history — threads on lumo.proton.me stay untouched
- **10-minute window**: approve on your device before the fork lapses

---

## Session-fork CLI (`lumo_box auth session-fork`)

Same session-fork mechanism as `/auth`, driven from the CLI: prints the `account.proton.me` URL (and optionally a QR code for Proton's "sign in with another device" feature), polls until approved, then writes the vault. Useful headless (over SSH) where no browser is available on the server.

Config: `auth.sessionFork` (`pollIntervalSeconds`, `maxPollAttempts`, `showQrCode`, ...). See `config.defaults.yaml`.

---

## Login with CAPTCHA (`lumo_box auth login-captcha`)

SRP password login via Arsylk's [proton-auth](https://github.com/Arsylk/proton-auth) Go CLI, which can also solve Proton CAPTCHA challenges through a local browser page. Requires building the Go binary (`npm run build:login-captcha`, Docker image ships it at `./dist/proton-auth-captcha`).

Config: `auth.loginCaptcha` (`binaryPath`, `captchaAutoOpen`, `extraArgs`) plus the shared SRP headers in `auth.login`.

### Limitations

- **Needs the Go binary**: build it or run in Docker
- **Local browser page for CAPTCHA**: `captchaAutoOpen: true` opens it in the default browser when a challenge appears

---

## Comparison

| Feature | Proton sign-in (/auth) | session-fork | login-captcha |
|---------|---------------|--------|--------|
| Conversation sync | Yes (when the fork carries Lumo scope) | Yes (when Lumo-scoped) | When Proton keys available |
| keyPassword | Yes | Yes | Yes |
| Token refresh | Automatic | Automatic | Automatic |
| 2FA support | Any (your device) | Any (your device) | Via CAPTCHA solve |
| CAPTCHA handling | Approve on your device | Approve on your device | Solved locally |
| Extra tools needed | None (web page) | None | Go binary |
| Setup complexity | Low | Low | Medium |

### Conversation Sync

Conversation sync needs a session with Lumo API scope plus real Proton keys:
- **Proton sign-in**: when the fork carries Lumo scope (tries `lumo.proton.me/api` first)
- **session-fork**: when the fork carries Lumo scope
- **login-captcha**: when SRP yields real Proton keys

---

## Token Refresh

All auth methods support automatic token refresh:

```yaml
auth:
  autoRefresh:
    enabled: true        # Enable automatic refresh (default: true)
    intervalHours: 20    # Scheduled refresh interval (default: 20)
    onError: true        # Refresh on 401 errors (default: true)
```

### How It Works

All methods store a `refreshToken` and use Proton's `/auth/refresh` endpoint:
- On a schedule (every `intervalHours`)
- On 401 errors (if `onError: true`)

If Proton rejects the refresh (401/403/422) or there is no refresh token, lumo_box **drops the session**: the vault is deleted, chat returns 503, `/health` shows `auth.available: false`, and `/auth` shows the login form with “Proton session expired… Log in again.” That is the re-login. Transient errors (network, 5xx) retry; three failures in a row also drop the session. When the refresh token is already dead, the remote revoke is deliberately skipped (nothing left to revoke) — the vault disappears without a call to Proton.

**Shared vault setups:** the atomic vault write follows symlinks, so a symlinked `sessions/vault.enc` (several instances sharing one login, slot-style setups) always lands on the link target and survives restarts.

Do not expect `/auth` to stay “signed in” with a dead refresh token. Log in on that page (or the Docker sidecar if Proton 2028 blocks the password form).

### Manual Refresh

- **CLI command**: `/refreshtokens`
- **API**: `POST /v1/auth/refresh` (needs the server API key, like the other `/v1/auth/*` routes. `/auth` and `/auth/*` do not.)

### Troubleshooting

When token refresh fails, make sure that:
- You don't reuse the same tokens across different machines.
- After a drop, `/auth` is the re-login. Chat clients should treat 401 `auth_required` / 503 the same way.

---

## Auth Status

Check current authentication status:

```bash
lumo_box auth status
```

Shows:
- Current auth method
- Token validity
- Conversation sync support status
- Any warnings

---

## Logout

**`/auth` page (or `POST /auth/logout`):** no API key. Revokes Proton, deletes the vault, and **keeps the server running** so you can log in as someone else.

**Chat `/logout`, or `POST /v1/auth/logout` (needs the server API key):** same revoke + delete, then **exits the process**. Docker `restart: unless-stopped` brings it back; a hand-started process you start again.

```bash
# Switch account — server stays up
curl -X POST http://localhost:3003/auth/logout

# API / chat — process exits
curl -X POST http://localhost:3003/v1/auth/logout \
  -H "Authorization: Bearer your-api-key"
```
