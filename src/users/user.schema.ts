import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ _id: false })
export class UserSettings {
  /** IANA zone, e.g. "Asia/Kolkata". Reading days and the week view use it. */
  @Prop({ default: 'UTC' })
  timezone!: string;

  /** Days you plan to read, 0 = Sunday … 6 = Saturday. Other days are rest days, not gaps. */
  @Prop({ type: [Number], default: [0, 1, 2, 3, 4, 5, 6] })
  readingDays!: number[];

  /** Length the session timer starts at. */
  @Prop({ default: 20 })
  defaultSessionMinutes!: number;

  /** Preferred reminder time "HH:mm" (stored for later reminder delivery). */
  @Prop()
  reminderTime?: string;
}

@Schema({ timestamps: true, collection: 'users' })
export class User {
  @Prop({ required: true, trim: true, maxlength: 80 })
  name!: string;

  @Prop({ required: true, unique: true, lowercase: true, trim: true, maxlength: 254 })
  email!: string;

  // bcrypt hash — never selected by default, never returned by the API
  @Prop({ required: true, select: false })
  passwordHash!: string;

  @Prop({ type: UserSettings, default: () => ({}) })
  settings!: UserSettings;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

/** Shape returned to clients. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  settings: UserSettings;
}

export const toPublicUser = (u: UserDocument): PublicUser => ({
  id: u.id,
  name: u.name,
  email: u.email,
  settings: {
    timezone: u.settings?.timezone ?? 'UTC',
    readingDays: u.settings?.readingDays?.length ? [...u.settings.readingDays] : [0, 1, 2, 3, 4, 5, 6],
    defaultSessionMinutes: u.settings?.defaultSessionMinutes ?? 20,
    reminderTime: u.settings?.reminderTime,
  },
});
