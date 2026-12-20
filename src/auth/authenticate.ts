/**
 * Authentication module for lumo-box
 *
 * Usage (via CLI):
 *   lumo_box auth                - Open /auth (Proton sign-in, like the desktop app)
 *   lumo_box auth session-fork   - Sign in via account.proton.me in your browser (recommended)
 *   lumo_box auth login-captcha  - Login with CAPTCHA support
 *   lumo_box auth status
 *
 * Updates config.yaml with selected values after successful auth.
 */

import { authMethodSchema } from "../app/config.js";
import { logger } from "../app/logger.js";
import {
  isDesktopLoginNeededError,
  beginDesktopLogin,
  checkDesktopLogin,
} from "./desktop-login.js";
import { runLoginCaptchaAuthentication } from "./login-captcha/authenticate.js";
import { runSessionForkAuthentication } from "./session-fork/authenticate.js";
import { AuthProvider } from "./providers/index.js";
import { printStatus, printSummary, runStatus } from "./status.js";
import { updateAuthConfig } from "./update-config.js";
import { print } from "../app/terminal.js";
import { openInSystemBrowser } from "../app/open-url.js";
import { loadConfigYaml } from "../app/config-file.js";
import { PORTS } from "../app/const.js";

function localAuthUrl(): string {
  // `tamer auth` loads config in cli mode, where the server section is not
  // merged, so getServerConfig() throws ("Server configuration required").
  // Read the listen port the same way the loader does: env override, then YAML.
  const envPort = Number(process.env.BOX_PORT);
  const yamlPort = (loadConfigYaml() as { server?: { port?: number } }).server
    ?.port;
  const port =
    Number.isInteger(envPort) && envPort > 0 ? envPort : yamlPort || PORTS.BOX;
  return `http://127.0.0.1:${port}/auth`;
}

function offerLocalAuthPage(): void {
  const url = localAuthUrl();
  print(`Log in in your browser (any OS):\n  ${url}\n`);
  try {
    openInSystemBrowser(url);
  } catch (error) {
    logger.warn({ error }, "Could not open the system browser");
  }
}

export async function runAuthCommand(argv: string[]): Promise<void> {
  const subArg = argv[0];

  if (subArg === "status") {
    return runStatus();
  }

  print("=== lumo-box authentication ===\n");

  if (!subArg) {
    offerLocalAuthPage();
    print(
      "The server must be running (`lumo_box server`). Sign in on that page.",
    );
    print(
      "Fallbacks: lumo_box auth session-fork | lumo_box auth login-captcha",
    );
    return;
  }

  const method = authMethodSchema.safeParse(subArg).data;
  if (!method) {
    print(`Unknown method: ${subArg}`);
    print(
      "Use: lumo_box auth | lumo_box auth session-fork | lumo_box auth login-captcha | lumo_box auth status",
    );
    process.exit(1);
  }

  print(`Auth method: ${method}\n`);

  try {
    let persistedMethod = method;

    switch (method) {
      case "login": {
        try {
          const login = await runSessionForkAuthentication();
          for (const warning of login.warnings) {
            logger.warn(warning);
          }
        } catch (error) {
          if (!isDesktopLoginNeededError(error)) throw error;
          const started = await beginDesktopLogin();
          print(
            "Proton blocked password login. Open this link on any device:\n",
          );
          print(started.url);
          print("\nWaiting for sign-in…");
          const deadline = Date.now() + 10 * 60 * 1000;
          let done = false;
          while (Date.now() < deadline) {
            const status = await checkDesktopLogin(started.id);
            if (status.ready) {
              persistedMethod = status.method;
              done = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 3000));
          }
          if (!done) throw new Error("Proton sign-in timed out");
        }
        break;
      }
      case "login-captcha":
        await runLoginCaptchaAuthentication();
        break;
      case "session-fork": {
        const result = await runSessionForkAuthentication();
        for (const warning of result.warnings) {
          logger.warn(warning);
        }
        break;
      }
      default:
        throw new Error(`Unknown auth method: ${method}`);
    }

    // Flush logger before showing status (pino is async)
    logger.flush();
    await new Promise((resolve) => setTimeout(resolve, 100));

    updateAuthConfig({ method: persistedMethod });

    // Show status after extraction - reload from vault
    const provider = await AuthProvider.create();
    const status = provider.getStatus();
    printStatus(status);
    printSummary(status, provider);

    print("\nYou can now run: lumo_box or lumo_box server");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ err: error }, `Authentication failed: ${message}`);
    process.exit(1);
  }
}
