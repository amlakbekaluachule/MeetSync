import { randomUUID } from 'crypto';

/**
 * In-memory implementation of the exact Prisma client surface MeetSync uses.
 *
 * This is the local/test fallback: when DATABASE_URL is unset (or
 * MEETSYNC_STORE=memory) the backend runs end-to-end with zero external
 * services. When DATABASE_URL is configured, the real Prisma/PostgreSQL
 * client is used instead (see ./index.ts). Data does not persist across
 * restarts in this mode — it is for development and smoke tests, not prod.
 */

type Record_ = Record<string, any>;

const now = () => new Date();
const id = () => randomUUID();

function project(record: Record_ | null, select?: Record<string, boolean>): any {
  if (!record) return null;
  if (!select) return { ...record };
  const out: Record_ = {};
  for (const key of Object.keys(select)) {
    if (select[key]) out[key] = record[key] ?? null;
  }
  return out;
}

export class MemoryStore {
  users: Record_[] = [];
  meetings: Record_[] = [];
  participants: Record_[] = [];
  calendarConnections: Record_[] = [];

  private userById(userId: string): Record_ | null {
    return this.users.find((u) => u.id === userId) || null;
  }

  private withMeetingRelations(meeting: Record_, include?: any): any {
    const out: Record_ = { ...meeting };
    if (include?.host) {
      out.host = project(this.userById(meeting.hostId), include.host.select);
    }
    if (include?.participants) {
      out.participants = this.participants
        .filter((p) => p.meetingId === meeting.id)
        .map((p) => {
          const participant: Record_ = { ...p };
          if (include.participants.include?.user) {
            participant.user = project(
              this.userById(p.userId),
              include.participants.include.user.select
            );
          }
          return participant;
        });
    }
    return out;
  }

  private matchesMeeting(meeting: Record_, where: any = {}): boolean {
    if (where.id && meeting.id !== where.id) return false;
    if (where.roomId && meeting.roomId !== where.roomId) return false;
    if (where.hostId && meeting.hostId !== where.hostId) return false;
    if (where.OR) {
      const ok = where.OR.some((clause: any) => {
        if (clause.hostId) return meeting.hostId === clause.hostId;
        if (clause.participants?.some?.userId) {
          return this.participants.some(
            (p) => p.meetingId === meeting.id && p.userId === clause.participants.some.userId
          );
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  user = {
    findUnique: async ({ where, select }: any) => {
      const user =
        this.users.find(
          (u) => (where.id && u.id === where.id) || (where.email && u.email === where.email)
        ) || null;
      return project(user, select);
    },
    create: async ({ data, select }: any) => {
      if (this.users.some((u) => u.email === data.email)) {
        throw new Error('Unique constraint failed on email');
      }
      const user: Record_ = {
        id: id(),
        avatar: null,
        timezone: 'UTC',
        createdAt: now(),
        updatedAt: now(),
        ...data,
      };
      this.users.push(user);
      return project(user, select);
    },
    upsert: async ({ where, create, update, select }: any) => {
      const existing = this.users.find((u) => u.email === where.email);
      if (existing) {
        Object.assign(existing, update, { updatedAt: now() });
        return project(existing, select);
      }
      return this.user.create({ data: create, select });
    },
    findMany: async ({ where, select, take }: any = {}) => {
      let rows = [...this.users];
      if (where?.OR) {
        rows = rows.filter((u) =>
          where.OR.some((clause: any) => {
            const [field, cond] = Object.entries(clause)[0] as [string, any];
            if (cond?.contains) {
              return String(u[field] || '')
                .toLowerCase()
                .includes(String(cond.contains).toLowerCase());
            }
            return u[field] === cond;
          })
        );
      }
      if (where?.NOT?.id) rows = rows.filter((u) => u.id !== where.NOT.id);
      if (take) rows = rows.slice(0, take);
      return rows.map((u) => project(u, select));
    },
  };

  meeting = {
    create: async ({ data, include }: any) => {
      const { participants, ...fields } = data;
      const meeting: Record_ = {
        id: id(),
        description: null,
        status: 'SCHEDULED',
        isRecurring: false,
        recurrenceRule: null,
        createdAt: now(),
        updatedAt: now(),
        ...fields,
      };
      this.meetings.push(meeting);
      const seen = new Set<string>();
      for (const p of participants?.create || []) {
        if (seen.has(p.userId)) continue;
        seen.add(p.userId);
        this.participants.push({
          id: id(),
          meetingId: meeting.id,
          joinedAt: null,
          leftAt: null,
          isHost: false,
          status: 'INVITED',
          ...p,
        });
      }
      return this.withMeetingRelations(meeting, include);
    },
    upsert: async ({ where, create, update, include }: any) => {
      const existing = this.meetings.find((m) => m.roomId === where.roomId);
      if (existing) {
        Object.assign(existing, update, { updatedAt: now() });
        return this.withMeetingRelations(existing, include);
      }
      return this.meeting.create({ data: create, include });
    },
    findMany: async ({ where, include, orderBy }: any = {}) => {
      let rows = this.meetings.filter((m) => this.matchesMeeting(m, where));
      if (orderBy?.startTime === 'desc') {
        rows = rows.sort((a, b) => +new Date(b.startTime) - +new Date(a.startTime));
      }
      return rows.map((m) => this.withMeetingRelations(m, include));
    },
    findFirst: async ({ where, include }: any = {}) => {
      const meeting = this.meetings.find((m) => this.matchesMeeting(m, where));
      return meeting ? this.withMeetingRelations(meeting, include) : null;
    },
    findUnique: async ({ where, include }: any) => {
      const meeting = this.meetings.find(
        (m) => (where.id && m.id === where.id) || (where.roomId && m.roomId === where.roomId)
      );
      return meeting ? this.withMeetingRelations(meeting, include) : null;
    },
    update: async ({ where, data, include }: any) => {
      const meeting = this.meetings.find((m) => m.id === where.id);
      if (!meeting) throw new Error('Meeting not found');
      Object.assign(meeting, data, { updatedAt: now() });
      return this.withMeetingRelations(meeting, include);
    },
    delete: async ({ where }: any) => {
      const idx = this.meetings.findIndex((m) => m.id === where.id);
      if (idx === -1) throw new Error('Meeting not found');
      const [meeting] = this.meetings.splice(idx, 1);
      this.participants = this.participants.filter((p) => p.meetingId !== meeting.id);
      return meeting;
    },
  };

  participant = {
    upsert: async ({ where, create, update, include }: any) => {
      const key = where.meetingId_userId;
      let participant = this.participants.find(
        (p) => p.meetingId === key.meetingId && p.userId === key.userId
      );
      if (participant) {
        Object.assign(participant, update);
      } else {
        participant = {
          id: id(),
          joinedAt: null,
          leftAt: null,
          isHost: false,
          status: 'INVITED',
          ...create,
        };
        this.participants.push(participant as Record_);
      }
      const out: Record_ = { ...(participant as Record_) };
      if (include?.user) out.user = project(this.userById((participant as Record_).userId), include.user.select);
      if (include?.meeting) {
        const meeting = this.meetings.find((m) => m.id === participant!.meetingId);
        out.meeting = meeting ? this.withMeetingRelations(meeting, include.meeting.include) : null;
      }
      return out;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const p of this.participants) {
        if (
          (!where.meetingId || p.meetingId === where.meetingId) &&
          (!where.userId || p.userId === where.userId)
        ) {
          Object.assign(p, data);
          count++;
        }
      }
      return { count };
    },
  };

  calendarConnection = {
    upsert: async ({ where, create, update }: any) => {
      const key = where.userId_provider;
      let conn = this.calendarConnections.find(
        (c) => c.userId === key.userId && c.provider === key.provider
      );
      if (conn) {
        Object.assign(conn, update, { updatedAt: now() });
      } else {
        conn = {
          id: id(),
          refreshToken: null,
          tokenExpiry: null,
          calendarId: null,
          isActive: true,
          createdAt: now(),
          updatedAt: now(),
          ...create,
        };
        this.calendarConnections.push(conn as Record_);
      }
      return { ...conn };
    },
    findMany: async ({ where, select }: any = {}) => {
      return this.calendarConnections
        .filter(
          (c) =>
            (!where?.userId || c.userId === where.userId) &&
            (where?.isActive === undefined || c.isActive === where.isActive)
        )
        .map((c) => project(c, select));
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const c of this.calendarConnections) {
        if ((!where.id || c.id === where.id) && (!where.userId || c.userId === where.userId)) {
          Object.assign(c, data, { updatedAt: now() });
          count++;
        }
      }
      return { count };
    },
  };

  async $connect(): Promise<void> {
    // In-memory: nothing to connect.
  }

  async $disconnect(): Promise<void> {
    // In-memory: nothing to disconnect.
  }
}
