import { Field, FIELD_META, FIELD_TYPE, Fields, FieldWithForeign, NestedObject, ORDER, OrderObj, IndexSettings } from "../../types";
import { WhereBuilder, WHERE_COMPARE, WHERE_TYPE, WhereArithmaticValue, WhereArithmatic, WHERE_ARITHMATIC } from "../../whereBuilder";
import { Connection } from '../common/connection';

export interface MysqlConnectionObject {
    host: string;
    username: string;
    password: string;
    database: string;
}

export interface MysqlConnectionUrl {
    url: string;
}

interface MysqlError {
    code: string;
    message: string;
}

interface MysqlWhereData {
    where: string;
    values: any[];
}

interface MysqlForeignKeyData {
    field: string;
    foreignTable: string;
    foreignField: string;
    id: string;
}

export default class MysqlConnection extends Connection {
    private initialConnectionData: MysqlConnectionObject | MysqlConnectionUrl;
    private connectionData: MysqlConnectionObject | null;

    constructor(data: MysqlConnectionObject | MysqlConnectionUrl, prefix = null) {
        super(prefix);

        this.initialConnectionData = data;
        this.connectionData = null;
    }

    async _query(query: string, bind?: any[]): Promise<any> {
        if (bind) {
            for (const item of bind) {
                if (item === undefined) {
                    throw new Error(`Got undefined bind for query ${query} with bind of ${bind}`);
                }
            }
        }

        const db = await this.getConnection();

        if (!db) {
            throw new Error("No mysql connection found");
        }

        //console.log(query, bind);

        return new Promise((resolve, reject) => {
            const callback = (error: string | null, results: any) => {
                if (error) {
                    reject(error);
                    return;
                }

                resolve(results);
            };
            if (bind) {
                db.execute(query, bind, callback);
            } else {
                db.query(query, callback);
            }
        });
    }

    static _getColumnFromType(type: FIELD_TYPE, fieldData: Field) {
        if (type === FIELD_TYPE.INT) {
            return 'INT';
        } else if (type === FIELD_TYPE.FLOAT) {
            return 'FLOAT';
        } else if (type === FIELD_TYPE.STRING) {
            if (fieldData.size) {
                return `VARCHAR(${fieldData.size})`;
            }
            return 'TEXT';
        } else if (type === FIELD_TYPE.JSON) {
            return 'TEXT';
        } else if (type === FIELD_TYPE.BIGINT) {
            return 'BIGINT';
        } else if (type === FIELD_TYPE.BOOLEAN) {
            return 'BOOLEAN';
        }
    }

    static _makeSafeValue(value: any) {
        if (typeof value === "string") {
            return `"${value}"`;
        }

        return value;
    }

    async createConnection() {
        if ('url' in this.initialConnectionData) {
            // break the url down into component pieces

            const urlPieces = new URL(this.initialConnectionData.url);

            let { protocol, host, username, password, pathname } = urlPieces;
            protocol = protocol.substring(0, protocol.length-1);

            const [ realHost, port ] = host.split(":");

            if (protocol !== "mysql") {
                throw new Error('DB connection url protocol must be mysql, got ' + protocol);
            }

            this.connectionData = {
                host: realHost,
                username,
                password,
                database: pathname.substr(1),
            };
        } else {
            this.connectionData = this.initialConnectionData;
        }

        // don't attempt to load this until we actually need it
        const mysql = await import('mysql2');
        const connection = mysql.createConnection({
            host: this.connectionData?.host,
            user: this.connectionData?.username,
            password: this.connectionData?.password,
            database: this.connectionData?.database,
        });

        connection.on('error', (e: MysqlError) => {
            if (e.message.includes('Connection lost') || e.message.includes('The client was disconnected') || e.message.includes('read ECONNRESET')) {
                this.log('Database server terminated the connection');
                this.close();
            } else if (e.code === "ER_BAD_DB_ERROR") {
                this.log(`Database ${this.connectionData?.database} does not exist, please create it manually with \n\nCREATE DATABASE ${this.connectionData?.database};\n\n`);
            } else {
                console.error(e);
            }
        });

        return connection;
    }

    async close() {
        const connection = this.connection;
        this.connection = null;
        if (connection) {
            return connection.close();
        }
    }

    _getFieldCreationString(fieldName: string, data: Field, ticks: string) {
        let fieldRow = ticks + fieldName + ticks + " " + MysqlConnection._getColumnFromType(data.type, data);

        if (data.meta) {
            if (data.meta.includes(FIELD_META.REQUIRED)) {
                fieldRow += ' NOT NULL'
            }
            if (data.meta.includes(FIELD_META.AUTO)) {
                fieldRow += ' AUTO_INCREMENT';
            }
        }

        if (data.default) {
            if (data.type === FIELD_TYPE.STRING) {
                if (!data.size) {
                    this.log(`MySQL does not support defaults on TEXT columns, ignoring`);
                } else {
                    fieldRow += ` DEFAULT "${data.default}"`;
                }
            } else if (data.type === FIELD_TYPE.JSON) {
                fieldRow += ` DEFAULT "${JSON.stringify(data.default)}"`;
            } else {
                fieldRow += ` DEFAULT ${data.default}`;
            }
        }

        return fieldRow;
    }

    _getForeignConstraintString(rowWithForeign: FieldWithForeign): string {
        const foreignData = rowWithForeign.foreign;
        const foreignTable = this.getTable(foreignData.table.getTable());
        const sql = `FOREIGN KEY (\`${rowWithForeign.localField}\`) REFERENCES \`${foreignTable}\`(\`${foreignData.field}\`)`;

        return sql;
    }

    static _generateWhereArithmatic(value: WhereArithmaticValue): { query: string, values: any[] } {
        if (typeof value === "string") {
            if (value.startsWith("field.")) {
                const [_, field] = value.split("field.");
                return {
                    query: "`" + field + "`",
                    values: [],
                };
            }

            return {
                query: "?",
                values: [`"${value}"`],
            };
        }
        
        if (typeof value === "number" || value === null || typeof value === "boolean") {
            return {
                query: "?",
                values: [value],
            };
        }

        const valueAsObj = value as Object;

        if (valueAsObj.hasOwnProperty('operator')) {
            const arithmatic = valueAsObj as WhereArithmatic;

            const leftResult = MysqlConnection._generateWhereArithmatic(arithmatic.left);
            const rightResult = MysqlConnection._generateWhereArithmatic(arithmatic.right);

            const values = [...leftResult.values, ...rightResult.values];

            let operator = '';
            switch (arithmatic.operator) {
                case WHERE_ARITHMATIC.DIVIDE:
                    operator = '/';
                    break;
                case WHERE_ARITHMATIC.MINUS:
                    operator = "-";
                    break;
                case WHERE_ARITHMATIC.PLUS:
                    operator = "+";
                    break;
                case WHERE_ARITHMATIC.TIMES:
                    operator = "*";
                    break;
            }
            return {
                query: `(${leftResult.query} ${operator} ${rightResult.query})`,
                values,
            }
        }

        throw new Error(`Unexpected object in WhereBuilder that does not conform to WhereArithmatic (${valueAsObj}`);
    }

    static _getEquality(key: string | null, value: WhereArithmaticValue, negated = false) {
        if (Array.isArray(value)) {
            const values = [];
            const questionList = [];
            for (const item of value) {
                questionList.push('?');
                values.push(item);
            }
            return {
                where: `\`${key}\` ${negated ? 'not in' : 'in'} (${questionList.join(', ')})`,
                values,
            };
        } else if (value === null) {
            return {
                where: `\`${key}\` ${negated ? 'is not' : 'is'} null`,
                values: [],
            };
        } else if (typeof value === "object") {
            const result = MysqlConnection._generateWhereArithmatic(value);

            return {
                where: `\`${key}\` ${negated ? '!=' : '='} ${result.query}`,
                values: result.values,
            };
        } else if (value === false) {
            if (negated) {
                return {
                    where: `(\`${key}\` != 0 && \`${key}\` is not null)`,
                    values: [],
                };
            }
            return {
                where: `(\`${key}\` = 0 || \`${key}\` is null)`,
                values: [],
            };
        } else {
            return {
                where: `\`${key}\` ${negated ? '!=' : '='} ?`,
                values: [value],
            };
        }
    }

    static _generateWhere(whereClause: WhereBuilder | NestedObject, fields: Fields): MysqlWhereData {
        // for some weird reason when we convert to JS, the instanceof is no longer working,
        // so fall back to checking the constructor name
        if (whereClause instanceof WhereBuilder || whereClause.constructor.name === "WhereBuilder") {
            if (whereClause.getType() === WHERE_TYPE.COMPARE) {
                if (whereClause.getComparison() === WHERE_COMPARE.EQ) {
                    return MysqlConnection._getEquality(whereClause.getField(), whereClause.getValue());
                } else if (whereClause.getComparison() === WHERE_COMPARE.NE) {
                    return MysqlConnection._getEquality(whereClause.getField(), whereClause.getValue(), true);
                } else if (whereClause.getComparison() === WHERE_COMPARE.LT) {
                    const { query, values } = MysqlConnection._generateWhereArithmatic(whereClause.getValue());
                    return {
                        where: `\`${whereClause.getField()}\` < ${query}`,
                        values,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.LTE) {
                    const { query, values } = MysqlConnection._generateWhereArithmatic(whereClause.getValue());
                    return {
                        where: `\`${whereClause.getField()}\` <= ${query}`,
                        values,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.GT) {
                    const { query, values } = MysqlConnection._generateWhereArithmatic(whereClause.getValue());
                    return {
                        where: `\`${whereClause.getField()}\` > ${query}`,
                        values,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.GTE) {
                    const { query, values } = MysqlConnection._generateWhereArithmatic(whereClause.getValue());
                    return {
                        where: `\`${whereClause.getField()}\` >= ${query}`,
                        values,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.LIKE) {
                    const key = whereClause.getField();
                    const field = fields[key];
                    if (!field) {
                        throw new Error(`No such field ${key}`);
                    }
                    if (field.type !== FIELD_TYPE.STRING) {
                        throw new Error(`Cannot use LIKE on field ${key} of type ${field.type}`);
                    }

                    return {
                        where: `\`${whereClause.getField()}\` LIKE ?`,
                        values: [`%${whereClause.getValue()}%`],
                    };
                } else {
                    throw new Error(`Unknown WhereBuilder Compare type ${whereClause.getComparison()}`);
                }
            } else if (whereClause.getType() === WHERE_TYPE.AND) {
                const fieldList = [];
                let values: any[] = [];
                for (const child of whereClause.getChildren()) {
                    const { values: childValues, where } = MysqlConnection._generateWhere(child, fields);
                    fieldList.push(`(${where})`);
                    values = [...values,...childValues];
                }

                return {
                    where: fieldList.join(" AND "),
                    values,
                };
            } else if (whereClause.getType() === WHERE_TYPE.OR) {
                const fieldList = [];
                let values: any[] = [];
                for (const child of whereClause.getChildren()) {
                    const { values: childValues, where } = MysqlConnection._generateWhere(child, fields);
                    fieldList.push(`(${where})`);
                    values = [...values,...childValues];
                }

                return {
                    where: fieldList.join(" OR "),
                    values,
                };
            } else if (whereClause.getType() === WHERE_TYPE.NESTED) {
                const { where: childWhere, values: childValues } = this._generateWhere(whereClause.getValue() as WhereBuilder | NestedObject, fields);
                const query = `\`${whereClause.getField()}\` ${whereClause.getInvert() ? 'not' : ''} in (SELECT ${whereClause.getExternalField()} FROM \`${whereClause.getTable()}\` WHERE ${childWhere})`
                return {
                    where: query,
                    values: childValues,
                };
            } else if (whereClause.getType() === WHERE_TYPE.IN) {
                const preparedValues: any[] = [];
                const questionMarks: string[] = [];
                whereClause.getValue().forEach((value: any) => {
                    preparedValues.push(MysqlConnection._makeSafeValue(value));
                    questionMarks.push("?");
                });
                const query = `\`${whereClause.getField()}\` ${whereClause.getInvert() ? 'not' : ''} in (${questionMarks.join(", ")})`;
                return {
                    where: query,
                    values: preparedValues,
                }
            } else {
                throw new Error(`Unknown WhereBuilder type ${whereClause.getType()}`);
            }
        } else {
            const fieldList: string[] = [];
            let values: any[] = [];
            Object.keys(whereClause).forEach((key) => {
                const value = whereClause[key];
                const { values: childValues, where } = MysqlConnection._getEquality(key, value);
                fieldList.push(where);
                values = [...values,...childValues];
            });

            return {
                where: fieldList.join(" AND "),
                values, 
            };
        }
    }

    async initializeTable(tableName: string, fields: Fields, indexes: IndexSettings[] = []) {
        if (!this.connectionData) {
            throw new Error('No connection');
        }
        const getTableQuery = "SELECT * FROM information_schema.tables WHERE table_schema = '" + this.connectionData.database + "' AND table_name = '" + this.getTable(tableName) + "' LIMIT 1;"

        const tableResult = await this._query(getTableQuery);

        if (tableResult.length === 0) {
            this.log("Table " + tableName + " not found, creating");
            let creationQuery = "CREATE TABLE `" + this.getTable(tableName) + "` ("

            let autoColumn = null;
            const rowsWithForeign: FieldWithForeign[] = [];
            const fieldList = Object.keys(fields).map((fieldName) => {
                const data = fields[fieldName];

                if (data.meta && data.meta.includes(FIELD_META.AUTO)) {
                    autoColumn = fieldName;
                }

                if (data.foreign) {
                    rowsWithForeign.push({
                        ...data,
                        foreign: data.foreign,
                        localField: fieldName,
                    });
                }

                return this._getFieldCreationString(fieldName, data, '`');
            });

            if (autoColumn) {
                fieldList.push("PRIMARY KEY (" + autoColumn + ")");
            }

            for (const rowWithForeign of rowsWithForeign) {
                fieldList.push(this._getForeignConstraintString(rowWithForeign));
            }

            creationQuery += fieldList.join(", ");
            creationQuery += ")";

            await this._query(creationQuery);
        } else {
            this.log("Verifying fields on table " + tableName);

            const oldFields = await this._query("DESCRIBE `" + this.getTable(tableName) + "`");

            const dbFields = oldFields.map((field: any) => {
                return field.Field;
            });

            const informationSchemas = await this._query(`SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_NAME = '${this.getTable(tableName)}'`);

            const foreignKeys: Record<string, MysqlForeignKeyData> = informationSchemas.filter((i: any) => !!i.REFERENCED_TABLE_NAME).map((i: any) => {
                return {
                    field: i.COLUMN_NAME,
                    foreignTable: i.REFERENCED_TABLE_NAME,
                    foreignField: i.REFERENCED_COLUMN_NAME,
                    id: i.CONSTRAINT_NAME,
                };
            }).reduce((obj: Record<string, MysqlForeignKeyData>, i: MysqlForeignKeyData) => {
                return {
                    ...obj,
                    [i.field]: i,
                };
            }, {});

            const localFields = Object.keys(fields);
            const missingInDb = [];
            for (const local of localFields) {
                if (!dbFields.includes(local)) {
                    missingInDb.push(local);
                }
            }

            if (missingInDb.length > 0) {
                const fieldStrings = [];
                const rowsWithForeign: FieldWithForeign[] = [];
                for (const missing of missingInDb) {
                    const data = fields[missing];
                    fieldStrings.push("ADD COLUMN " + this._getFieldCreationString(missing, data, '`'));
                    if (data.foreign) {
                        rowsWithForeign.push({
                            ...data,
                            foreign: data.foreign,
                            localField: missing,
                        });
                    }
                }

                const query = "ALTER TABLE `" + this.getTable(tableName) + "` " + fieldStrings.join(", ");
                await this._query(query);

                for (const rowWithForeign of rowsWithForeign) {
                    const foreignQuery = this._getForeignConstraintString(rowWithForeign);
                    const fullQuery = `ALTER TABLE \`${this.getTable(tableName)}\` ADD CONSTRAINT ${foreignQuery}`;
                    await this._query(fullQuery);
                }
            }

            // foreign key changes for existing fields
            for (const local of localFields) {
                // this is handled in field creation, so we don't handle foreign here
                if (missingInDb.includes(local)) continue;
                const oldForeignData = foreignKeys[local];

                const data = fields[local];

                const lp = `${this.getTable(tableName)}:${local}`;
                const newForeignData = data.foreign;
                if (oldForeignData && newForeignData) {
                    if (
                        this.getTable(newForeignData.table.getTable()) !== oldForeignData.foreignTable ||
                        newForeignData.field !== oldForeignData.foreignField
                    ) {
                        this.log(`${lp}: Detected changed foreign key. Attempting reconcilation`);

                        const allOldKey = await this._query(`SELECT DISTINCT \`${local}\` FROM \`${this.getTable(tableName)}\``);
                        const allOldValues = allOldKey.map((row: any) => row[local]);
                        this.log(`${lp}: Found ${allOldValues.length} distinct values on table`);

                        const allNewKey = await this._query(`SELECT DISTINCT \`${newForeignData.field}\` FROM \`${this.getTable(newForeignData.table.getTable())}\``);
                        const allNewValues = allNewKey.map((row: any) => row[newForeignData.field]);
                        this.log(`${lp}: Found ${allNewValues.length} distinct values on new foreign table "${newForeignData.table.getTable()}"`);

                        const difference = allOldValues.filter((item: any) => !allNewValues.includes(item));

                        if (difference.length > 0) {
                            this.log(`${lp}: There are ${difference.length} values that do not exist in the new foreign table: ${difference}`);
                            throw new Error(`Cannot update foreign key for ${lp} - some values do not exist in the new foreign table`);
                        }

                        this.log(`${lp}: All expected values exist in the new foreign table, we can proceed.`);

                        const newConstraint = this._getForeignConstraintString({
                            ...data,
                            foreign: newForeignData,
                            localField: local,
                        });
                        const query = `ALTER TABLE \`${this.getTable(tableName)}\` DROP FOREIGN KEY \`${oldForeignData.id}\`, ADD CONSTRAINT ${newConstraint};`;

                        await this._query(query);
                        this.log(`${lp}: Foreign key sucessfully updated`);
                    }
                } else if (!oldForeignData && newForeignData) {
                    this.log(`${lp}: Add new foreign key`);
                    const foreignQuery = this._getForeignConstraintString({
                        ...data,
                        localField: local,
                        foreign: newForeignData,
                    });
                    const fullQuery = `ALTER TABLE \`${this.getTable(tableName)}\` ADD CONSTRAINT ${foreignQuery}`;
                    await this._query(fullQuery);
                }
            }
        }
        // create indexes
        for (const index of indexes) {
            // auto-generate a name if not provided
            const autoName = index.fields.join("_");
            let indexName;

            if (index.name) {
                // Use the provided name as-is
                indexName = index.name;
            } else {
                // Auto-generate a consistent name
                indexName = `${tableName}_${autoName}_idx`;
            }
            const checkIndexQuery = `SHOW INDEX FROM \`${this.getTable(tableName)}\` WHERE Key_name = ?`;
            const indexResult = await this._query(checkIndexQuery, [indexName]);
            if (indexResult.length === 0) {
                const uniqueStr = index.unique ? 'UNIQUE' : '';
                this.log(`Creating ${uniqueStr ? 'unique ' : ''}index ${indexName} on table ${tableName}`);
                
                const fieldsStr = index.fields.map((field) => `\`${field}\``).join(', ');
                const createIndexQuery = `CREATE ${uniqueStr} INDEX \`${indexName}\` ON \`${this.getTable(tableName)}\` (${fieldsStr})`;
                await this._query(createIndexQuery);
            }
        }
        
    }

    async insert(tableName: string, fieldData: Fields, insertData: NestedObject) {
        let query = "INSERT INTO `" + this.getTable(tableName) + "` (";

        const fieldList: string[] = [];
        const valueList: any[] = [];
        const valueKeys: string[] = [];

        Object.keys(insertData).forEach((key) => {
            const value = insertData[key];
            fieldList.push(`\`${key}\``);
            valueList.push(value);
            valueKeys.push("?");
        });

        query += fieldList.join(", ") + ") VALUES(" + valueKeys.join(", ") + ")";

        const result = await this._query(query, valueList);
        return result.insertId;
    }

    async insertMany(tableName: string, fieldData: Fields, insertData: NestedObject[]): Promise<number[]> {
        let query = "INSERT INTO `" + this.getTable(tableName) + "` (";

        const fieldSet = new Set<string>();

        // first find ALL the fields
        for (const row of insertData) {
            Object.keys(row).forEach((key) => {
                fieldSet.add(key);
            });
        }

        const fieldList = Array.from(fieldSet);
        const valueList: any[] = [];

        const valuesRows: string[] = [];
        for (const row of insertData) {
            const valueKeys: string[] = [];
            for (const key of fieldList) {
                const value = row[key];
                valueList.push(value || null);
                valueKeys.push("?");
            }
            valuesRows.push("(" + valueKeys.join(", ") + ")");
        }

        query += fieldList.join(", ") + ") VALUES " + valuesRows.join(',');

        const result = await this._query(query, valueList);

        // I dunno if I trust this but apparently there's not a better way
        const firstId = result.insertId;
        const count = result.affectedRows;

        const ids = Array.from(
        { length: count },
        (_, i) => firstId + i
        );

        return ids;
    }

    async search(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject, order?: OrderObj, limit?: number, offset?: number): Promise<any[]> {
        try {
            let query = "SELECT * FROM `" + tableName + "`";

            const { where, values } = MysqlConnection._generateWhere(whereClause, fields);

            if (where.length > 0) {
                query += " WHERE " + where;
            }

            if (order) {
                const orderList = [];
                for (const field in order) {
                    const direction = order[field];
                    let directionStr = '';
                    if (direction === ORDER.ASC) {
                        directionStr = 'ASC';
                    } else if (direction === ORDER.DESC) {
                        directionStr = 'DESC';
                    }
                    // would love to parameterize this but it crashes if I do
                    orderList.push(`\`${field}\` ${directionStr}`);
                    //values.push(field);
                }
                query += " ORDER BY " + orderList.join(", ");
            } else {
                query += " ORDER BY id asc";
            }

            if (limit) {
                query += " LIMIT ?";
                values.push(limit.toString());
        
                if (offset) {
                    query += " OFFSET ?";
                    values.push(offset.toString());
                }
            } else if (offset) {
                throw new Error("Mysql does not support offset without limit");
            }

            const results = await this._query(query, values);

            return results;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run search against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async count(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject) {
        try {
            let query = "SELECT COUNT(*) as `count` FROM `" + tableName + "`";

            const { where, values } = MysqlConnection._generateWhere(whereClause, fields);

            if (where.length > 0) {
                query += " WHERE " + where;
            }

            const results = await this._query(query, values);

            return results[0].count;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run count against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async update(tableName: string, id: number, update: NestedObject): Promise<any> {
        let query = "UPDATE `" + this.getTable(tableName) + "` SET ";

        const fieldRows: string[] = [];
        const values = [];
        Object.keys(update).forEach((key) => {
            fieldRows.push(`\`${key}\` = ?`);
            values.push(update[key]);
        });

        query += fieldRows.join(", ");
        query += " WHERE `id` = ?";
        values.push(id);

        await this._query(query, values);
    }

    async delete(tableName: string, id: number) {
        const query = "DELETE FROM `" + this.getTable(tableName) + "` WHERE `id` = ?";
        await this._query(query, [id]);
    }
}