// electron-builder `afterSign` hook: notarize and staple the signed .app before
// electron-builder packs it into the DMG and ZIP, so the artifacts we ship carry
// the stapled ticket. (Notarizing after packaging only stapled the loose .app in
// release/, leaving users with copies that need an online Gatekeeper lookup.)
//
// Notarization itself stays in fastlane (`notarize_binary`), which reads the App
// Store Connect key from env vars: no key file is written into the checkout.
// Opt-in via CLOUDUP_NOTARIZE=1 (set by CI) so local signed builds don't need
// notary credentials. electron-builder only calls this hook after it signed.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function afterSign(context) {
	if (context.electronPlatformName !== 'darwin') return;
	if (process.env.CLOUDUP_NOTARIZE !== '1') {
		console.log('  • skipping notarization (CLOUDUP_NOTARIZE is not 1)');
		return;
	}

	const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
	execFileSync('bundle', ['exec', 'fastlane', 'notarize_binary', `app_path:${appPath}`], {
		stdio: 'inherit',
	});
};
