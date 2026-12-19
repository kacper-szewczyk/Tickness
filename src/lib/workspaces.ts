import { i18n } from '../i18n'
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore'
import type { User } from 'firebase/auth'
import type { WeekStart } from './dates'
import { callFunction, db } from './firebase'
import type { WorkspaceSettings } from './workspaceSettings'

export type WorkspaceRole = 'owner' | 'manager' | 'member'

export type Workspace = {
  id: string
  name: string
  ownerUid: string
  role: WorkspaceRole
  weekStartsOn: number
  /** The current user's IANA timezone snapshot in this workspace; see `WorkspaceMember.timezone`. */
  timezone?: string
  /** Whether the owner turned on clocking in and out. */
  attendanceEnabled: boolean
}

export type WorkspaceMember = {
  uid: string
  email: string
  displayName: string
  role: WorkspaceRole
  status?: 'active' | 'removed'
  /** IANA timezone snapshot from joining, used for budget days; missing on members who joined before it existed. */
  timezone?: string
  joinedAt: unknown
}
/** Owners and managers can read every workspace time entry and report on all users. */
export function canSeeAllEntries(role: WorkspaceRole | undefined): boolean {
  return role === 'owner' || role === 'manager'
}

export type WorkspaceInvitation = {
  id: string
  email: string
  role: 'member'
  status: 'pending' | 'accepted' | 'revoked'
  expiresAt: { toDate(): Date }
}

function activeWorkspaceKey(uid: string): string {
  return `ticknest.activeWorkspace.${uid}`
}

export function getSavedWorkspaceId(uid: string): string | null {
  return window.localStorage.getItem(activeWorkspaceKey(uid))
}

export function saveActiveWorkspaceId(uid: string, workspaceId: string): void {
  window.localStorage.setItem(activeWorkspaceKey(uid), workspaceId)
}

export function subscribeToMembershipStatus(workspaceId: string, uid: string, onRemoved: () => void): Unsubscribe {
  return onSnapshot(doc(db, 'workspaces', workspaceId, 'members', uid), (snapshot) => {
    if (snapshot.exists() && snapshot.data().status === 'removed') onRemoved()
  })
}

export async function loadWorkspaces(user: User): Promise<Workspace[]> {
  const memberships = await getDocs(query(collectionGroup(db, 'members'), where('uid', '==', user.uid)))
  const workspaces = await Promise.all(
    memberships.docs
      .filter((membership) => membership.data().status !== 'removed')
      .map(async (membership): Promise<Workspace | null> => {
        const workspaceRef = doc(db, 'workspaces', membership.ref.parent.parent!.id)
        const workspaceSnapshot = await getDoc(workspaceRef)
        if (!workspaceSnapshot.exists()) return null
        const workspace = workspaceSnapshot.data()
        return {
          id: workspaceSnapshot.id,
          name: workspace.name as string,
          ownerUid: workspace.ownerUid as string,
          role: membership.data().role as Workspace['role'],
          weekStartsOn: typeof workspace.weekStartsOn === 'number' ? workspace.weekStartsOn : 1,
          timezone: typeof membership.data().timezone === 'string' ? (membership.data().timezone as string) : undefined,
          attendanceEnabled: workspace.attendanceEnabled === true,
        }
      }),
  )
  return workspaces.filter((workspace): workspace is Workspace => workspace !== null)
}

/** Owner-only: the rules allow just the name, week start and update time to change. */
export async function updateWorkspaceSettings(workspaceId: string, settings: WorkspaceSettings): Promise<void> {
  await updateDoc(doc(db, 'workspaces', workspaceId), {
    name: settings.name,
    weekStartsOn: settings.weekStartsOn,
    updatedAt: serverTimestamp(),
  })
}

export async function createWorkspace(user: User, name: string, weekStartsOn: WeekStart): Promise<string> {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const { workspaceId } = await callFunction<
    { name: string; displayName: string; timezone: string; weekStartsOn: WeekStart },
    { workspaceId: string }
  >('createWorkspace', { name, displayName: user.displayName ?? '', timezone, weekStartsOn })
  saveActiveWorkspaceId(user.uid, workspaceId)
  return workspaceId
}

export async function acceptWorkspaceInvitation(
  user: User,
  workspaceId: string,
  invitationId: string,
  token: string,
): Promise<void> {
  if (!user.emailVerified || !user.email) {
    throw new Error(i18n.t('errors.verifyEmailBeforeInvite'))
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  await callFunction<
    { workspaceId: string; invitationId: string; token: string; displayName: string; timezone: string },
    { workspaceId: string }
  >('acceptWorkspaceInvitation', { workspaceId, invitationId, token, displayName: user.displayName ?? '', timezone })
  saveActiveWorkspaceId(user.uid, workspaceId)
}

export function subscribeToWorkspaceMembers(
  workspaceId: string,
  onChange: (members: WorkspaceMember[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, 'workspaces', workspaceId, 'members'),
    (snapshot) => {
      onChange(snapshot.docs.map((item) => ({ uid: item.id, ...item.data() }) as WorkspaceMember))
    },
    onError,
  )
}

export function subscribeToWorkspaceInvitations(
  workspaceId: string,
  onChange: (invitations: WorkspaceInvitation[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'workspaces', workspaceId, 'invitations'), where('status', '==', 'pending')),
    (snapshot) => {
      onChange(snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as WorkspaceInvitation))
    },
    onError,
  )
}

/**
 * Follows how many active members and pending invitations a workspace has; owner-only, since only owners
 * can list invitations. Reports once both counts have loaded.
 */
export function subscribeToTeamSize(
  workspaceId: string,
  onChange: (team: { activeMembers: number; pendingInvitations: number }) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  let activeMembers: number | undefined
  let pendingInvitations: number | undefined
  const report = () => {
    if (activeMembers !== undefined && pendingInvitations !== undefined) onChange({ activeMembers, pendingInvitations })
  }
  const stopMembers = subscribeToWorkspaceMembers(
    workspaceId,
    (members) => {
      activeMembers = members.filter((member) => member.status !== 'removed').length
      report()
    },
    onError,
  )
  const stopInvitations = subscribeToWorkspaceInvitations(
    workspaceId,
    (invitations) => {
      pendingInvitations = invitations.length
      report()
    },
    onError,
  )
  return () => {
    stopMembers()
    stopInvitations()
  }
}

export async function createWorkspaceInvitation(
  workspaceId: string,
  email: string,
): Promise<{ invitationId: string; token: string; expiresAt: number }> {
  return callFunction<
    { workspaceId: string; email: string },
    { invitationId: string; token: string; expiresAt: number }
  >('createWorkspaceInvitation', { workspaceId, email })
}

export async function revokeWorkspaceInvitation(workspaceId: string, invitationId: string): Promise<void> {
  await callFunction<{ workspaceId: string; invitationId: string }, { invitationId: string }>(
    'revokeWorkspaceInvitation',
    { workspaceId, invitationId },
  )
}

export async function removeWorkspaceMember(workspaceId: string, memberUid: string): Promise<void> {
  await callFunction<{ workspaceId: string; memberUid: string }, { memberUid: string }>('removeWorkspaceMember', {
    workspaceId,
    memberUid,
  })
}

export async function setWorkspaceMemberRole(
  workspaceId: string,
  memberUid: string,
  role: Exclude<WorkspaceRole, 'owner'>,
): Promise<void> {
  await callFunction<
    { workspaceId: string; memberUid: string; role: Exclude<WorkspaceRole, 'owner'> },
    { memberUid: string; role: string }
  >('setWorkspaceMemberRole', { workspaceId, memberUid, role })
}
