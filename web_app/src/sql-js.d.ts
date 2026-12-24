declare module 'sql.js' {
  export interface SqlStatement {
    bind(params?: Array<string | number | null>): boolean;
    run(params?: Array<string | number | null>): void;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): void;
  }

  export interface Database {
    run(sql: string, params?: Array<string | number | null>): Database;
    prepare(sql: string): SqlStatement;
    export(): Uint8Array;
    close(): void;
  }

  export interface SqlJsStatic {
    Database: new (data?: ArrayLike<number> | null) => Database;
  }

  export default function initSqlJs(config?: {
    locateFile?: (file: string) => string;
  }): Promise<SqlJsStatic>;
}
