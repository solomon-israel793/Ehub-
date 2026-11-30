import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { calendarEvents, ehubState, schools, users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  extra?: { name?: string; role?: string; schoolId?: string; matric?: string; level?: string }
) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        name: extra?.name || '',
        role: extra?.role || 'student',
        schoolId: extra?.schoolId || '',
        matric: extra?.matric || '',
        level: extra?.level || '',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          ...(extra?.name !== undefined ? { name: extra.name } : {}),
          ...(extra?.role !== undefined ? { role: extra.role } : {}),
          ...(extra?.schoolId !== undefined ? { schoolId: extra.schoolId } : {}),
          ...(extra?.matric !== undefined ? { matric: extra.matric } : {}),
          ...(extra?.level !== undefined ? { level: extra.level } : {}),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Failed to synchronize user account. Please try again.', { cause: error });
  }
}

export async function getUsers() {
  try {
    return await db.select().from(users);
  } catch (error) {
    console.error('Database query failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function loadSnapshotFromCloudSql(): Promise<{ version: number; payload: any } | null> {
  try {
    const rows = await db
      .select()
      .from(ehubState)
      .where(eq(ehubState.storeKey, 'primary'))
      .limit(1);
    if (!rows.length) return null;
    return {
      version: rows[0].version,
      payload: rows[0].payload,
    };
  } catch (error) {
    console.error('Database snapshot load failed:', error);
    throw new Error('Failed to load application state.', { cause: error });
  }
}

export async function saveSnapshotToCloudSql(version: number, payload: any): Promise<void> {
  try {
    await db
      .insert(ehubState)
      .values({
        storeKey: 'primary',
        version,
        payload,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: ehubState.storeKey,
        set: {
          version,
          payload,
          updatedAt: new Date(),
        },
      });

    if (Array.isArray(payload?.schools)) {
      for (const sc of payload.schools) {
        if (!sc?._id) continue;
        await db
          .insert(schools)
          .values({
            schoolUid: String(sc._id),
            name: String(sc.name || ''),
            type: String(sc.type || 'university'),
            email: String(sc.email || ''),
            session: String(sc.session || '2025/2026'),
            semester: String(sc.semester || 'first'),
            metadata: {
              logo: sc.logo || '',
              faculties: sc.faculties || [],
              sessionsHistory: sc.sessionsHistory || [],
            },
          })
          .onConflictDoUpdate({
            target: schools.schoolUid,
            set: {
              name: String(sc.name || ''),
              type: String(sc.type || 'university'),
              email: String(sc.email || ''),
              session: String(sc.session || '2025/2026'),
              semester: String(sc.semester || 'first'),
              metadata: {
                logo: sc.logo || '',
                faculties: sc.faculties || [],
                sessionsHistory: sc.sessionsHistory || [],
              },
            },
          });
      }
    }

    if (Array.isArray(payload?.users)) {
      for (const u of payload.users) {
        if (!u?.id) continue;
        await db
          .insert(users)
          .values({
            uid: String(u.id),
            email: String(u.email || ''),
            name: String(u.name || ''),
            role: String(u.role || 'student'),
            schoolId: String(u.schoolId || ''),
            matric: String(u.matric || ''),
            level: String(u.level || ''),
            isActive: u.isActive !== false,
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: {
              email: String(u.email || ''),
              name: String(u.name || ''),
              role: String(u.role || 'student'),
              schoolId: String(u.schoolId || ''),
              matric: String(u.matric || ''),
              level: String(u.level || ''),
              isActive: u.isActive !== false,
            },
          });
      }
    }

    if (Array.isArray(payload?.calendar)) {
      const schoolRowMap = new Map<string, number>();
      const allSchools = await db.select({ id: schools.id, schoolUid: schools.schoolUid }).from(schools);
      allSchools.forEach((s) => schoolRowMap.set(s.schoolUid, s.id));

      for (const ev of payload.calendar) {
        if (!ev?._id || !ev?.schoolId) continue;
        await db
          .insert(calendarEvents)
          .values({
            eventUid: String(ev._id),
            schoolId: schoolRowMap.get(String(ev.schoolId)) ?? null,
            schoolUid: String(ev.schoolId),
            title: String(ev.title || ''),
            category: String(ev.category || 'other'),
            startDate: String(ev.startDate || ''),
            endDate: String(ev.endDate || ev.startDate || ''),
            session: String(ev.session || ''),
            semester: String(ev.semester || ''),
            level: String(ev.level || ''),
            description: String(ev.description || ''),
          })
          .onConflictDoUpdate({
            target: calendarEvents.eventUid,
            set: {
              schoolId: schoolRowMap.get(String(ev.schoolId)) ?? null,
              schoolUid: String(ev.schoolId),
              title: String(ev.title || ''),
              category: String(ev.category || 'other'),
              startDate: String(ev.startDate || ''),
              endDate: String(ev.endDate || ev.startDate || ''),
              session: String(ev.session || ''),
              semester: String(ev.semester || ''),
              level: String(ev.level || ''),
              description: String(ev.description || ''),
            },
          });
      }
    }
  } catch (error) {
    console.error('Database snapshot save failed:', error);
    throw new Error('Failed to save application state.', { cause: error });
  }
}
