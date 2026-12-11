const path = require("node:path");
const { execFileSync } = require("node:child_process");

/**
 * Ensures macOS builds have a valid ad-hoc signature when no paid Apple Developer
 * certificate (CSC_LINK) is configured. Without ad-hoc signing, macOS Apple Silicon
 * reports the app as "damaged" instead of allowing "Open Anyway".
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") {
    return;
  }
  if (process.env.CSC_LINK) {
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  console.log(`[afterPack] Applying ad-hoc codesign to ${appPath}`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], {
    stdio: "inherit",
  });
};
