import { lstatSync, realpathSync } from 'node:fs';
import { guestSuspendedMessage } from './metadata.mjs';

const denied = () => Object.assign(new Error('ERR_IOS_GUEST_ROOT_GRANT: invalid, changed or already used Linux system-disk ticket'), { code: 'ERR_IOS_GUEST_ROOT_GRANT' });
const suspended = () => Object.assign(new Error(guestSuspendedMessage), { code: 'ERR_IOS_GUEST_SUSPENDED' });
const identityNumber = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value)
  && BigInt(value) <= 0xffffffffffffffffn;

// The installed Linux system disk is writable for every policy except
// read-only: workspace-write and danger-full-access already carry the user's
// approval for this engine's execution ticket, and the Linux rootfs is a
// disposable installation that can be reinstalled from Settings. The native
// side still requires the exact installation identity (device + inode), which
// is captured once here and re-checked before every ticket is prepared or
// activated, and the ticket stays bound to one argv, workspace, mode and
// signal between prepare and activate.
export function createRootWriteGrants({ root, identity, readMetadata }) {
  // The native Owner holds this directory open until its last coordinator ends.
  // A fresh lstat alone could mistake a deleted/reinstalled root with a reused
  // inode for the installation the current engine owner was built for. Never
  // replace this identity.
  if (!identityNumber(identity?.expectedRootDevice) || !identityNumber(identity?.expectedRootInode)
    || typeof readMetadata !== 'function') throw denied();
  const permission = Object.freeze({ expectedRootDevice: identity.expectedRootDevice,
    expectedRootInode: identity.expectedRootInode });
  const device = BigInt(permission.expectedRootDevice), inode = BigInt(permission.expectedRootInode);
  const pending = new WeakMap();
  let active = true;
  const checkRoot = () => {
    if (!active) throw denied();
    if (readMetadata()?.suspended === true) throw suspended();
    let now;
    try { now = lstatSync(root, { bigint: true }); } catch { throw denied(); }
    if (now.dev !== device || now.ino !== inode || !now.isDirectory()) throw denied();
  };
  checkRoot();
  // cwd is not part of the ticket: the guest provider maps workdir aliases and
  // rejects anything outside /workspace itself (including /tmp), while the ticket
  // stays bound to one argv, workspace, mode and signal between prepare/activate.
  const matches = (record, argv, policy) => record.mode === policy.mode &&
    realpathSync(policy.workspaceRoot) === record.workspace &&
    argv.length === record.argv.length && argv.every((value, index) => value === record.argv[index]);
  return Object.freeze({
    prepare(argv, policy, signal) {
      if (!active || policy == null) return undefined;
      if (policy.mode === 'read-only') return undefined;
      if (!['workspace-write', 'danger-full-access'].includes(policy.mode)) throw denied();
      if (!Array.isArray(argv) || typeof policy.workspaceRoot !== 'string') throw denied();
      if (signal?.aborted) throw denied();
      checkRoot();
      const ticket = Object.freeze({});
      pending.set(ticket, { argv: [...argv], mode: policy.mode,
        workspace: realpathSync(policy.workspaceRoot), signal });
      return ticket;
    },
    activate(ticket, argv, policy, _cwd, signal) {
      if (ticket === undefined) return undefined;
      const record = pending.get(ticket);
      if (!record) throw denied();
      pending.delete(ticket);
      if (!policy || !Array.isArray(argv) || record.signal !== signal ||
          record.signal?.aborted === true || signal?.aborted === true ||
          !matches(record, argv, policy)) throw denied();
      checkRoot();
      return permission;
    },
    // Revocation cannot close the native anchor: a failed JS drain can precede
    // an already running coordinator's initialize/start/cleanup.
    close() { active = false; },
  });
}
