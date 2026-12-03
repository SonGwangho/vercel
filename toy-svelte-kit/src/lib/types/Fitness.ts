export type FitnessMemo = {
  id: string;
  author: string;
  authorId?: string | null;
  body: string;
  revision: number;
};

export type FitnessAuthorOption = {
  id: string;
  nickname: string;
};

export type FitnessAuthor = FitnessAuthorOption & {
  name: string;
  telegramId: string;
};

export type FitnessRecord = {
  date: string;
  isUnavailable: boolean;
  isAvailable: boolean;
  memo: string;
  memos: FitnessMemo[];
};

export type FitnessCalendarData = {
  records: FitnessRecord[];
  authors: FitnessAuthorOption[];
};

export type FitnessRecordSaveRequest =
  | { action: "availability"; date: string; isAvailable: boolean; isUnavailable: boolean }
  | { action: "addMemo" | "editMemo"; date: string; memo: FitnessMemo }
  | { action: "deleteMemo"; date: string; memo: Pick<FitnessMemo, "id" | "revision"> };

export type FitnessRecordSaveResponse = Pick<FitnessCalendarData, "records">;

export type FitnessSchedule = Pick<FitnessRecord, "date" | "isAvailable" | "isUnavailable"> & {
  memos: Pick<FitnessMemo, "author" | "body">[];
};

export type FitnessWeeklySchedule = {
  weekStart: string;
  weekEnd: string;
  schedules: (FitnessSchedule & { dayOfWeek: string })[];
};
