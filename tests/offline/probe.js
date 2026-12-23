import { unlockVault } from "/vault.js";

// No passphrase or derived bytes ever enter this worker.
onmessage = async ({ data: { api, account } }) => {
  let derived = false;
  try {
    await unlockVault(api, account, "", async () => {
      derived = true;
      throw Error("Unexpected derivation");
    });
    postMessage(false);
  } catch (error) {
    postMessage(!derived && error.message === "Unlock requires a window");
  }
};
