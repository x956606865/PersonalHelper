// The test process only needs round trips for synthetic credentials in its own profile.
export async function useTestCredentials(electronApp, profile) {
  await electronApp.evaluate(({app, safeStorage}, profile) => {
    if (app.getPath('userData') !== profile || (process.platform === 'darwin' && !app.commandLine.hasSwitch('use-mock-keychain'))) {
      throw new Error('AI fixture requires an isolated launch');
    }
    const credentials = new Map();
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = value => {
      const handle = Buffer.from(globalThis.crypto.randomUUID());
      credentials.set(handle.toString(), value);
      return handle;
    };
    safeStorage.decryptString = handle => {
      if (!credentials.has(handle.toString())) throw new Error('Unknown test credential');
      return credentials.get(handle.toString());
    };
    if (process.platform === 'linux') safeStorage.getSelectedStorageBackend = () => 'mock';
  }, profile);
}
