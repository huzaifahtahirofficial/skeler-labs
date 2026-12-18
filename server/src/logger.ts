export type LogFields = Record<string, unknown>;

function emit(level: string, msg: string, fields?: LogFields): void {
  const entry: Record<string, unknown> = {
    time: new Date().toISOString(),
    level,
    msg,
    ...fields,
  };
  const line = JSON.stringify(entry, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  if (level === "ERROR") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

export const log = {
  info(msg: string, fields?: LogFields) {
    emit("INFO", msg, fields);
  },
  warn(msg: string, fields?: LogFields) {
    emit("WARN", msg, fields);
  },
  error(msg: string, fields?: LogFields) {
    emit("ERROR", msg, fields);
  },
};
