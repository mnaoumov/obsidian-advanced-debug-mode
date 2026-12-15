import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { CpuProfileComponent } from './cpu-profile-component.ts';

import {
  CancelStartupProfileCommandHandler,
  ProfileNextStartupCommandHandler,
  RecordCpuProfileCommandHandler,
  ShowLastCpuProfileCommandHandler,
  StopCpuProfileCommandHandler
} from './cpu-profile-commands.ts';

describe('RecordCpuProfileCommandHandler', () => {
  it('should record while a recording can start', () => {
    const record = vi.fn(() => Promise.resolve(null));
    let canRecord = false;
    const command = new RecordCpuProfileCommandHandler(castTo<CpuProfileComponent>({ canRecord: () => canRecord, record })).buildCommand();

    expect(command.id).toBe('record-cpu-profile');
    expect(command.name).toBe('Record CPU profile');
    expect(command.checkCallback?.(true)).toBe(false);
    canRecord = true;
    expect(command.checkCallback?.(true)).toBe(true);
    command.checkCallback?.(false);
    expect(record).toHaveBeenCalledOnce();
  });
});

describe('StopCpuProfileCommandHandler', () => {
  it('should stop a running recording', () => {
    const stop = vi.fn();
    let isRecording = false;
    const command = new StopCpuProfileCommandHandler(castTo<CpuProfileComponent>({ isRecording: () => isRecording, stop })).buildCommand();

    expect(command.id).toBe('stop-cpu-profile');
    expect(command.checkCallback?.(true)).toBe(false);
    isRecording = true;
    command.checkCallback?.(false);
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe('ShowLastCpuProfileCommandHandler', () => {
  it('should open the last recording once there is one', () => {
    const openLastRecording = vi.fn();
    let lastRecording: null | object = null;
    const command = new ShowLastCpuProfileCommandHandler(castTo<CpuProfileComponent>({ getLastRecording: () => lastRecording, openLastRecording })).buildCommand();

    expect(command.id).toBe('show-last-cpu-profile');
    expect(command.checkCallback?.(true)).toBe(false);
    lastRecording = {};
    command.checkCallback?.(false);
    expect(openLastRecording).toHaveBeenCalledOnce();
  });
});

describe('ProfileNextStartupCommandHandler', () => {
  it('should arm the startup profile while it can be armed', () => {
    const armStartupProfile = vi.fn(() => noopAsync());
    let canArm = false;
    const command = new ProfileNextStartupCommandHandler(castTo<CpuProfileComponent>({ armStartupProfile, canArmStartupProfile: () => canArm })).buildCommand();

    expect(command.id).toBe('profile-next-startup');
    expect(command.name).toBe('Profile the next startup');
    expect(command.checkCallback?.(true)).toBe(false);
    canArm = true;
    command.checkCallback?.(false);
    expect(armStartupProfile).toHaveBeenCalledOnce();
  });
});

describe('CancelStartupProfileCommandHandler', () => {
  it('should cancel an armed startup profile', () => {
    const cancelStartupProfile = vi.fn(() => noopAsync());
    let isArmed = false;
    const command = new CancelStartupProfileCommandHandler(castTo<CpuProfileComponent>({ cancelStartupProfile, isStartupProfileArmed: () => isArmed })).buildCommand();

    expect(command.id).toBe('cancel-startup-profile');
    expect(command.checkCallback?.(true)).toBe(false);
    isArmed = true;
    command.checkCallback?.(false);
    expect(cancelStartupProfile).toHaveBeenCalledOnce();
  });
});
