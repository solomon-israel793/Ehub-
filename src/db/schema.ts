import { relations } from 'drizzle-orm';
import { boolean, integer, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').default(''),
  role: text('role').notNull().default('student'),
  schoolId: text('school_id').default(''),
  matric: text('matric').default(''),
  level: text('level').default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow(),
});

export const schools = pgTable('schools', {
  id: serial('id').primaryKey(),
  schoolUid: text('school_uid').notNull().unique(),
  name: text('name').notNull(),
  type: text('type').notNull().default('university'),
  email: text('email').notNull(),
  session: text('session').notNull().default('2025/2026'),
  semester: text('semester').notNull().default('first'),
  metadata: jsonb('metadata').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const calendarEvents = pgTable('calendar_events', {
  id: serial('id').primaryKey(),
  eventUid: text('event_uid').notNull().unique(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'cascade' }),
  schoolUid: text('school_uid').notNull(),
  title: text('title').notNull(),
  category: text('category').notNull().default('other'),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  session: text('session').default(''),
  semester: text('semester').default(''),
  level: text('level').default(''),
  description: text('description').default(''),
  createdAt: timestamp('created_at').defaultNow(),
});

export const ehubState = pgTable('ehub_state', {
  id: serial('id').primaryKey(),
  storeKey: text('store_key').notNull().unique(),
  version: integer('version').notNull().default(1),
  payload: jsonb('payload').notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const usersRelations = relations(users, ({ one }) => ({
  school: one(schools, {
    fields: [users.schoolId],
    references: [schools.schoolUid],
  }),
}));

export const schoolsRelations = relations(schools, ({ many }) => ({
  calendarEvents: many(calendarEvents),
}));

export const calendarEventsRelations = relations(calendarEvents, ({ one }) => ({
  school: one(schools, {
    fields: [calendarEvents.schoolId],
    references: [schools.id],
  }),
}));
