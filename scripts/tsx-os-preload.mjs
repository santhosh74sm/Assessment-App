import os from 'node:os';

const originalUserInfo = os.userInfo;

os.userInfo = (...args) => {
  try {
    return originalUserInfo(...args);
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      error?.code !== 'ERR_SYSTEM_ERROR' ||
      error?.info?.syscall !== 'uv_os_get_passwd' ||
      error?.info?.code !== 'ENOMEM'
    ) {
      throw error;
    }

    return {
      username: process.env.USERNAME || 'node',
      uid: -1,
      gid: -1,
      shell: null,
      homedir: process.env.USERPROFILE || process.cwd(),
    };
  }
};
