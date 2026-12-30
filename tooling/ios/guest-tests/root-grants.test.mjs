// A fixture-owned FD emulates native.rootIdentity; native Owner teardown is
// tested separately. Linux rootfs writes follow the confinement ticket:
// every policy except read-only makes the installed system disk writable.
import { createRootWriteGrants } from '../../../runtime/ios/guest/root-grants.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const grantError = { code: 'ERR_IOS_GUEST_ROOT_GRANT' };
const pausedError = { code: 'ERR_IOS_GUEST_SUSPENDED' };
function fixture(t, mode = 'workspace-write') {
  const base = mkdtempSync(join(tmpdir(), 'root-grant-'));
  const root = join(base, 'root'), workspace = join(base, 'workspace');
  mkdirSync(root); mkdirSync(workspace);
  let fd, owner;
  t.after(() => { owner?.close(); if (fd !== undefined) closeSync(fd); rmSync(base, { recursive: true, force: true }); });
  fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const held = fstatSync(fd, { bigint: true });
  const identity = Object.freeze({ expectedRootDevice: held.dev.toString(), expectedRootInode: held.ino.toString() });
  const state = { suspended: false, reads: 0 };
  const readMetadata = () => { state.reads++; return { suspended: state.suspended }; };
  owner = createRootWriteGrants({ root, identity, readMetadata });
  const call = new AbortController(), task = new AbortController();
  const argv = ['bash', '-c', 'true'], policy = { mode, workspaceRoot: workspace };
  return { owner, root, workspace, fd, identity, state, readMetadata, call, task, argv, policy,
    activate: (ticket, current = policy, cwd = workspace, signal = task.signal) => owner.activate(ticket, argv, current, cwd, signal) };
}

for (const mode of ['workspace-write', 'danger-full-access']) {
  test(`${mode} makes the installed Linux system disk writable without another approval`, t => {
    const f = fixture(t, mode);
    const ticket = f.owner.prepare(f.argv, f.policy, f.task.signal);
    assert.deepEqual(f.activate(ticket), f.identity);
    assert.throws(() => f.activate(ticket), grantError, 'a ticket is consumed on activation');
    // A later call is a fresh ticket, not a one-call grant.
    const next = f.owner.prepare(f.argv, f.policy, f.task.signal);
    assert.deepEqual(f.activate(next), f.identity);
  });
}

test('read-only mode never makes the system disk or its metadata writable', t => {
  const f = fixture(t, 'read-only'); f.state.reads = 0;
  assert.equal(f.owner.prepare(f.argv, f.policy, f.task.signal), undefined);
  assert.equal(f.activate(undefined), undefined);
  const forged = { ...f.policy, rootWritable: true, linux_root_write: 'forged' };
  assert.equal(f.owner.prepare(f.argv, forged, f.task.signal), undefined);
  assert.equal(f.activate(undefined, forged), undefined);
  assert.equal(f.state.reads, 0, 'read-only never probes metadata');
  rmSync(f.root, { recursive: true });
  assert.equal(f.owner.prepare(f.argv, f.policy, f.task.signal), undefined);
  assert.equal(f.state.reads, 0);
});

test('unknown or malformed policies and argv fail closed', t => {
  const f = fixture(t); f.state.reads = 0;
  assert.equal(f.owner.prepare(f.argv, undefined, f.task.signal), undefined);
  assert.equal(f.owner.prepare(f.argv, null, f.task.signal), undefined);
  for (const policy of [{ mode: 'administrator', workspaceRoot: f.workspace }, { mode: 'workspace-write' }]) {
    assert.throws(() => f.owner.prepare(f.argv, policy, f.task.signal), grantError);
  }
  assert.throws(() => f.owner.prepare('not-an-argv', f.policy, f.task.signal), grantError);
  assert.equal(f.state.reads, 0);
});

test('tickets resolve workspace aliases and leave cwd validation to the guest provider', t => {
  const f = fixture(t);
  const project = join(f.workspace, 'project');
  mkdirSync(project);
  const alias = join(f.workspace, 'alias');
  symlinkSync(project, alias);
  for (const cwd of [join(f.workspace, '.', 'project'), alias, f.workspace, join(f.workspace, '..', 'outside')]) {
    const ticket = f.owner.prepare(f.argv, f.policy, f.task.signal);
    assert.deepEqual(f.owner.activate(ticket, f.argv, f.policy, cwd, f.task.signal), f.identity);
  }
  const aliasPolicy = { ...f.policy, workspaceRoot: alias };
  const canonical = f.owner.prepare(f.argv, aliasPolicy, f.task.signal);
  assert.deepEqual(f.owner.activate(canonical, f.argv, aliasPolicy, alias, f.task.signal), f.identity);
});

for (const point of ['abort-before-prepare', 'abort-after-prepare', 'wrong-signal',
  'wrong-command', 'wrong-workspace', 'wrong-mode', 'closed-owner']) {
  test(`changed or cancelled ticket fails closed: ${point}`, t => {
    const f = fixture(t);
    assert.throws(() => {
      if (point === 'abort-before-prepare') f.task.abort();
      const ticket = f.owner.prepare(f.argv, f.policy, f.task.signal);
      const argv = [...f.argv];
      let signal = f.task.signal;
      if (point === 'abort-after-prepare') f.task.abort();
      if (point === 'wrong-signal') signal = new AbortController().signal;
      if (point === 'wrong-command') argv[2] = 'false';
      if (point === 'wrong-workspace') f.policy.workspaceRoot = f.root;
      if (point === 'wrong-mode') f.policy.mode = 'danger-full-access';
      if (point === 'closed-owner') f.owner.close();
      f.owner.activate(ticket, argv, f.policy, f.workspace, signal);
    }, grantError);
  });
}

test('suspended metadata rejects prepare and consumes an already prepared ticket', t => {
  const f = fixture(t);
  const prepared = f.owner.prepare(f.argv, f.policy, f.task.signal);
  f.state.suspended = true;
  assert.throws(() => f.owner.prepare(f.argv, f.policy, f.task.signal), pausedError);
  assert.throws(() => f.activate(prepared), pausedError);
  f.state.suspended = false;
  assert.throws(() => f.activate(prepared), grantError, 'the suspended ticket was consumed');
  const resumed = f.owner.prepare(f.argv, f.policy, f.task.signal);
  assert.deepEqual(f.activate(resumed), f.identity, 'a fresh ticket works after resume');
});

test('native identity is mandatory, immutable, and checked on construction', t => {
  const f = fixture(t);
  for (const identity of [undefined, {}, { ...f.identity, expectedRootInode: '01' },
    { ...f.identity, expectedRootInode: '18446744073709551616' },
    { ...f.identity, expectedRootInode: (BigInt(f.identity.expectedRootInode) + 1n).toString() }]) {
    assert.throws(() => createRootWriteGrants({ root: f.root, identity, readMetadata: f.readMetadata }), grantError);
  }
});

for (const phase of ['prepare', 'activate']) {
  test(`deletion/reinstallation before ${phase} cannot reuse the installation identity`, t => {
    const f = fixture(t);
    let ticket;
    if (phase === 'activate') ticket = f.owner.prepare(f.argv, f.policy, f.task.signal);
    rmSync(f.root, { recursive: true });
    mkdirSync(f.root);
    assert.throws(() => phase === 'prepare' ? f.owner.prepare(f.argv, f.policy, f.task.signal) : f.activate(ticket), grantError);
    const replacement = lstatSync(f.root, { bigint: true });
    assert.notEqual(replacement.ino.toString(), f.identity.expectedRootInode);
    // Revocation must not close an anchor still owned by a native coordinator.
    f.owner.close(); f.owner.close();
    assert.equal(fstatSync(f.fd, { bigint: true }).ino.toString(), f.identity.expectedRootInode);
  });
}
