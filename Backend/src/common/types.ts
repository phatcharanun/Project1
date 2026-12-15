// What the modules need from pg, ioredis and the mailer: small enough for the tests to fake.
export interface QueryResult {
    rows: any[];
    rowCount?: number | null;
}

export interface Queryable {
    query(sql: string, params?: unknown[]): Promise<QueryResult>;
}

export interface RedisLike {
    get(key: string): Promise<string | null>;
    getdel(key: string): Promise<string | null>;
    set(key: string, value: string, ...args: (string | number)[]): Promise<string | null>;
    del(...keys: string[]): Promise<number>;
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<number>;
}

export interface Mail {
    to: string;
    subject: string;
    text: string;
}

export type SendMail = (mail: Mail) => Promise<unknown>;

export const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
