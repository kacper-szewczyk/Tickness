import { collection, doc, onSnapshot, orderBy, query, Timestamp, type Unsubscribe } from 'firebase/firestore'
import type { ClockDirection, ClockResult } from './attendance'
import { callFunction, db } from './firebase'

/** A kiosk is opened at `https://app/?kiosk`. The address holds no secret: the tablet is connected with a code. */
export const KIOSK_PARAM = 'kiosk'

export function kioskUrl(origin: string): string {
  return `${new URL('/', origin).toString()}?${KIOSK_PARAM}`
}

// The tablet's own side: no signed-in user, only the key from pairing.

/** What a connected tablet remembers. The key can do nothing but send PINs, and only until it is disconnected. */
export type KioskDevice = { token: string; kioskName: string; workspaceName: string }

const DEVICE_KEY = 'ticknest:kiosk'

export function loadKioskDevice(): KioskDevice | null {
  try {
    const device = JSON.parse(window.localStorage.getItem(DEVICE_KEY) ?? 'null') as Partial<KioskDevice> | null
    if (typeof device?.token !== 'string') return null
    return {
      token: device.token,
      kioskName: String(device.kioskName ?? ''),
      workspaceName: String(device.workspaceName ?? ''),
    }
  } catch {
    return null
  }
}

/** Remembers or forgets the key. Without storage the tablet works until it is reloaded. */
export function saveKioskDevice(device: KioskDevice | null): void {
  try {
    if (device) window.localStorage.setItem(DEVICE_KEY, JSON.stringify(device))
    else window.localStorage.removeItem(DEVICE_KEY)
  } catch {
    // Storage is blocked or full.
  }
}

export function pairKiosk(code: string): Promise<KioskDevice> {
  return callFunction<{ code: string }, KioskDevice>('pairKiosk', { code })
}

export type KioskMember = { name: string; startAt: number | null; missedStartAt: number | null }

export function identifyOnKiosk(token: string, pin: string): Promise<KioskMember> {
  return callFunction<{ token: string; pin: string }, KioskMember>('identifyOnKiosk', { token, pin })
}

export function clockOnKiosk(token: string, pin: string, direction: ClockDirection): Promise<ClockResult> {
  return callFunction<{ token: string; pin: string; direction: ClockDirection; timezone: string }, ClockResult>(
    'clockOnKiosk',
    { token, pin, direction, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' },
  )
}

// What owners and managers see and do.

/** A kiosk, with times in epoch milliseconds. */
export type Kiosk = {
  id: string
  name: string
  /** When its pairing code stops working; null once a tablet used it. */
  codeExpiresMs: number | null
  lastUsedMs: number | null
}

const millisOf = (value: unknown) => (value instanceof Timestamp ? value.toMillis() : null)

/** Owners and managers only. */
export function subscribeToKiosks(
  workspaceId: string,
  onChange: (kiosks: Kiosk[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'workspaces', workspaceId, 'kiosks'), orderBy('name')),
    (snapshot) =>
      onChange(
        snapshot.docs.map((item) => {
          const data = item.data()
          return {
            id: item.id,
            name: data.name as string,
            codeExpiresMs: millisOf(data.codeExpiresAt),
            lastUsedMs: millisOf(data.lastUsedAt),
          }
        }),
      ),
    onError,
  )
}

/** Follows when each person's PIN was set, by UID. Owners and managers only. */
export function subscribeToPins(
  workspaceId: string,
  onChange: (setMs: Map<string, number>) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, 'workspaces', workspaceId, 'attendancePins'),
    (snapshot) =>
      onChange(new Map(snapshot.docs.map((item) => [item.id, (item.data().setAt as Timestamp).toMillis()]))),
    onError,
  )
}

/** Follows whether a member has a PIN. */
export function subscribeToHasPin(
  workspaceId: string,
  uid: string,
  onChange: (hasPin: boolean) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'workspaces', workspaceId, 'attendancePins', uid),
    (snapshot) => onChange(snapshot.exists()),
    onError,
  )
}

/** Replaces a member's PIN and returns the new one, which can't be read again. */
export async function setAttendancePin(workspaceId: string, memberUid: string): Promise<string> {
  const { pin } = await callFunction<{ workspaceId: string; memberUid: string }, { pin: string }>('setAttendancePin', {
    workspaceId,
    memberUid,
  })
  return pin
}

export type PairingCode = { kioskId: string; code: string; expiresAt: number }

export function createKiosk(workspaceId: string, name: string): Promise<PairingCode> {
  return callFunction<{ workspaceId: string; name: string }, PairingCode>('createKiosk', { workspaceId, name })
}

export async function removeKiosk(workspaceId: string, kioskId: string): Promise<void> {
  await callFunction<{ workspaceId: string; kioskId: string }, unknown>('removeKiosk', { workspaceId, kioskId })
}
