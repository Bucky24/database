import { WhereBuilder, WHERE_COMPARE, WHERE_TYPE, WhereArithmaticValue, WhereArithmatic, WHERE_ARITHMATIC } from '../../whereBuilder';
import { Connection } from '../common/connection';
import { Field, FIELD_META, FIELD_TYPE, Fields, FieldWithForeign, NestedObject, ORDER, OrderObj, IndexSettings } from '../../types';
import { postgresConnection } from '.';

export interface PostgresConnectionUrl {
    url: string;
    ssl?: boolean;
}

export interface PostgresConnectionObject {
    host: string,
    username: string,
    password: string,
    database: string,
    port: number,
}

export interface PostgresWhere {
    where: string;
    values: any[];
    questionCount: number;
}

export interface PostgresResult {
    rows: any[];
}

interface PostgresForeignKeyData {
    field: string;
    foreignTable: string;
    foreignField: string;
    id: string;
}

export default class PostgresConnection extends Connection {
    private connectionData: PostgresConnectionObject | PostgresConnectionUrl;

    constructor(data: PostgresConnectionObject | PostgresConnectionUrl, prefix = null) {
        super(prefix);

        this.connectionData = data;
    }

    async createConnection() {
        const { default: { Client }} = await import('pg');
        let client;

        if ("url" in this.connectionData) {
            const data = this.connectionData as PostgresConnectionUrl;
            const config = {
                connectionString: data.url,
                ssl: data.ssl ? {rejectUnauthorized: false} : undefined,
            }
            client = new Client(config);
        } else {
            client = new Client({
                host: this.connectionData.host,
                port: this.connectionData.port,
                user: this.connectionData.username,
                password: this.connectionData.password,
                database: this.connectionData.database,
            });
        }

        return new Promise((resolve, reject) => {
            client.connect((error) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(client);
                }
            });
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

    async _query(query: string, bind?: any[]): Promise<PostgresResult> {
        // check for undefined bind
        if (bind) {
            for (const item of bind) {
                if (item === undefined) {
                    throw new Error(`Got undefined bind for query ${query} with bind of ${bind}`);
                }
            }
        }

        //console.log(query, bind);

        const db = await this.getConnection();

        return new Promise(async (resolve, reject) => {
            try {
                let result;
                if (bind) {
                    result = await db.query(query, bind);
                } else {
                    result = await db.query(query);
                }
                resolve(result);
            } catch (error: any) {
                if (error.message.startsWith("syntax error")) {
                    reject(new Error("Syntax error for query " + query + ": " + error.message));
                } else {
                    reject(`Error for query ${query}: ${error}`);
                }
            }
        });
    }

    _getFieldCreationString(fieldName: string, data: Field, ticks: string) {
        const auto = data.meta && data.meta.includes(FIELD_META.AUTO)

        let fieldRow = ticks + fieldName + ticks;
        const fieldType = PostgresConnection._getColumnFromType(data.type, data);
        fieldRow += " " + fieldType;

        if (data.meta) {
            if (data.meta.includes(FIELD_META.REQUIRED)) {
                fieldRow += ' NOT NULL'
            }
            if (data.meta.includes(FIELD_META.AUTO)) {
                fieldRow += ' GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
            }
        }

        if (data.default !== undefined) {
            fieldRow += ' DEFAULT ';
            if (data.type === FIELD_TYPE.STRING) {
                fieldRow += `'${data.default}'`;
            } else if (data.type === FIELD_TYPE.JSON) {
                fieldRow += `'${JSON.stringify(data.default)}'::json`;
            } else {
                fieldRow += data.default;
            }
        }

        if (data.foreign) {
            const foreignTable = this.getTable(data.foreign.table.getTable());
            fieldRow += ` REFERENCES "${foreignTable}" ("${data.foreign.field}")`;
        }

        return fieldRow;
    }

    static _generateWhereArithmatic(value: WhereArithmaticValue, questionCount: number): { query: string, values: any[] } {
        if (typeof value === "string") {
            if (value.startsWith("field.")) {
                const [_, field] = value.split("field.");
                return {
                    query: `"${field}"`,
                    values: [],
                };
            }

            return {
                query: `$${questionCount + 1}::text`,
                values: [`"${value}"`],
            };
        }
        
        if (typeof value === "number" || typeof value === "boolean") {
            // figure out what type postgres wants for this data
            let type = "boolean";
            if (typeof value === "number") {
                if (Math.floor(value) !== value) {
                    type = "double precision";
                } else {
                    type = "bigint";
                }
            }

            return {
                query: `$${questionCount + 1}::${type}`,
                values: [value],
            };
        }

        if (value === null) {
            return {
                query: `null`,
                values: [],
            };
        }

        const valueAsObj = value as Object;

        if (valueAsObj.hasOwnProperty('operator')) {
            const arithmatic = valueAsObj as WhereArithmatic;

            const leftResult = PostgresConnection._generateWhereArithmatic(arithmatic.left, questionCount);
            questionCount += leftResult.values.length;
            const rightResult = PostgresConnection._generateWhereArithmatic(arithmatic.right, questionCount);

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

    static _getEquality(key: string | null, value: any, questionCount: number, negated = false) {
        if (Array.isArray(value)) {
            const values = [];
            const questionList = [];
            for (const item of value) {
                values.push(item);
                questionList.push("$" + (questionCount + 1));
                questionCount ++;
            }

            return {
                where: `"${key}" ${negated ? 'not in' : 'in'} (${questionList.join(', ')})`,
                values,
            };
        } else if (value === null) {
            return {
                where: `"${key}" ${negated ? 'is not': 'is'} null`,
                values: [],
            };
        } else if (typeof value === "object") {
            const result = PostgresConnection._generateWhereArithmatic(value, questionCount);

            return {
                where: `${key} ${negated ? '!=' : '='} ${result.query}`,
                values: result.values,
            };
        } else if (value === false) {
            if (negated) {
                return {
                    where: `("${key}" != false and "${key}" is not null)`,
                    values: [],
                };
            }
            return {
                where: `("${key}" = false or "${key}" is null)`,
                values: [],
            };
        } else {
            return {
                where: `"${key}" ${negated ? '!=' : '='} $${questionCount + 1}`,
                values: [value],
            };
        }
    }

    static _getWhere(whereClause: WhereBuilder | NestedObject, fields: Fields, questionCount = 0): PostgresWhere {
        // for some weird reason when we convert to JS, the instanceof is no longer working,
        // so fall back to checking the constructor name
        if (whereClause instanceof WhereBuilder || whereClause.constructor.name === "WhereBuilder") {
            if (whereClause.getType() === WHERE_TYPE.COMPARE) {
                if (whereClause.getComparison() === WHERE_COMPARE.EQ) {
                    const { values, where } = PostgresConnection._getEquality(whereClause.getField(), whereClause.getValue(), questionCount);

                    return {
                        where,
                        values,
                        questionCount: questionCount + values.length,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.NE) {
                    const { values, where } = PostgresConnection._getEquality(whereClause.getField(), whereClause.getValue(), questionCount, true);

                    return {
                        where,
                        values,
                        questionCount: questionCount + values.length,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.LT) {
                    const { query, values } = PostgresConnection._generateWhereArithmatic(whereClause.getValue(), questionCount);
                    return {
                        where: `"${whereClause.getField()}" < ${query}`,
                        values,
                        questionCount: questionCount + values.length,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.LTE) {
                    const { query, values } = PostgresConnection._generateWhereArithmatic(whereClause.getValue(), questionCount);
                    return {
                        where: `"${whereClause.getField()}" <= ${query}`,
                        values,
                        questionCount: questionCount + values.length,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.GT) {
                    const { query, values } = PostgresConnection._generateWhereArithmatic(whereClause.getValue(), questionCount);
                    return {
                        where: `"${whereClause.getField()}" > ${query}`,
                        values,
                        questionCount: questionCount + values.length,
                    };
                } else if (whereClause.getComparison() === WHERE_COMPARE.GTE) {
                    const { query, values } = PostgresConnection._generateWhereArithmatic(whereClause.getValue(), questionCount);
                    return {
                        where: `"${whereClause.getField()}" >= ${query}`,
                        values,
                        questionCount: questionCount + values.length,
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
                        where: `"${whereClause.getField()}" ILIKE $${questionCount+1}`,
                        values: [`%${whereClause.getValue()}%`],
                        questionCount: questionCount + 1,
                    };
                } else {
                    throw new Error(`Unknown WhereBuilder Compare type ${whereClause.getComparison()}`);
                }
            } else if (whereClause.getType() === WHERE_TYPE.AND) {
                const fieldList = [];
                let values: any[] = [];
                for (const child of whereClause.getChildren()) {
                    const { values: childValues, where } = PostgresConnection._getWhere(child, fields, questionCount);
                    fieldList.push(`(${where})`);
                    values = [...values,...childValues];
                    questionCount += childValues.length;
                }

                return {
                    where: fieldList.join(" AND "),
                    values,
                    questionCount,
                };
            } else if (whereClause.getType() === WHERE_TYPE.OR) {
                const fieldList: string[] = [];
                let values: any[] = [];
                for (const child of whereClause.getChildren()) {
                    const { values: childValues, where } = PostgresConnection._getWhere(child, fields, questionCount);
                    fieldList.push(`(${where})`);
                    values = [...values,...childValues];
                    questionCount += childValues.length;
                }

                return {
                    where: fieldList.join(" OR "),
                    values,
                    questionCount,
                };
            } else if (whereClause.getType() === WHERE_TYPE.NESTED) {
                const { where: childWhere, values: childValues, questionCount: childQuestionCount } = this._getWhere(whereClause.getValue() as WhereBuilder | NestedObject, fields, questionCount);
                const query = `\"${whereClause.getField()}\" ${whereClause.getInvert() ? 'not' : ''} in (SELECT \"${whereClause.getExternalField()}\" FROM \"${whereClause.getTable()}\" WHERE ${childWhere})`
                return {
                    where: query,
                    values: childValues,
                    questionCount: childQuestionCount
                };
            } else if (whereClause.getType() === WHERE_TYPE.IN) {
                const preparedValues: any[] = [];
                whereClause.getValue().forEach((value: any) => {
                    preparedValues.push(PostgresConnection._makeSafeValue(value));
                });
                const query = `"${whereClause.getField()}" ${whereClause.getInvert() ? `!= ALL(${questionCount + 1})` : `= ANY($${questionCount + 1})`}`;
                return {
                    where: query,
                    values: [preparedValues.join(", ")],
                    questionCount: questionCount + 1,
                }
            } else {
                throw new Error(`Unknown WhereBuilder type ${whereClause.getType()}`);
            }
        } else {
            const fieldList: string[] = [];
            let values: any[] = [];
            Object.keys(whereClause).forEach((key) => {
                const value = whereClause[key];
                const { values: childValues, where } = PostgresConnection._getEquality(key, value, questionCount);
                
                questionCount += childValues.length;
                fieldList.push(where);
                values = [...values,...childValues];
            });

            return {
                where: fieldList.join(" AND "),
                values,
                questionCount,
            };
        }
    }

    static _processRows(fields: Fields, rows: any[]) {
        for (const row of rows) {
            for (const key in row) {
                const field = fields[key];
                if (!field) {
                    continue;
                }

                if (field.type === FIELD_TYPE.BIGINT) {
                    // bigint specically comes back as string for whatever reason
                    // and we can't have that
                    if (row[key] !== undefined && row[key] !== null) {
                        row[key] = parseInt(row[key] as unknown as string, 10);
                    }
                }
            }
        }
    }

    async initializeTable(tableName: string, fields: Fields, indexes: IndexSettings[] = []) {
        // first see if our versions table exists
        const getTableQuery = "SELECT * FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = '" + this.getTable(tableName) + "' LIMIT 1;"

        const tableResult = await this._query(getTableQuery);
        let rows = tableResult.rows;

        if (rows.length === 0) {
            this.log("Table " + tableName + " not found, creating");
            let creationQuery = "CREATE TABLE \"" + this.getTable(tableName) + "\" ("

            const fieldList = Object.keys(fields).map((fieldName) => {
                const data = fields[fieldName];

                const fieldRow = this._getFieldCreationString(fieldName, data, '\"');

                return fieldRow;
            });

            creationQuery += fieldList.join(", ");
            creationQuery += ")";

            await this._query(creationQuery);
        } else {
            this.log("Verifying fields on table " + tableName);

            const oldFields = await this._query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = '" + this.getTable(tableName) + "' order by ordinal_position asc");
            const dbFields = oldFields.rows.map((field) => {
                return field.column_name;
            });

            const informationSchemas = await this._query(`SELECT      
    kcu.constraint_name as id,
    kcu.column_name AS field,
    ccu.table_name AS "foreignTable",
    ccu.column_name AS "foreignField"
FROM information_schema.table_constraints AS tc 
JOIN information_schema.key_column_usage AS kcu
    ON tc.constraint_name = kcu.constraint_name
    AND tc.table_schema = kcu.table_schema
JOIN information_schema.constraint_column_usage AS ccu
    ON ccu.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'FOREIGN KEY' 
  AND tc.table_name = '${this.getTable(tableName)}';`);

            const foreignKeys: Record<string, PostgresForeignKeyData> = informationSchemas.rows.reduce((obj: Record<string, PostgresForeignKeyData>, i: PostgresForeignKeyData) => {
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
                    fieldStrings.push("ADD COLUMN " + this._getFieldCreationString(missing, data, '\"'));
                    if (data.foreign) {
                        rowsWithForeign.push({
                            ...data,
                            foreign: data.foreign,
                            localField: missing,
                        });
                    }
                }

                const query = "ALTER TABLE \"" + this.getTable(tableName) + "\" " + fieldStrings.join(", ");
                await this._query(query);

                for (const rowWithForeign of rowsWithForeign) {
                    const foreignTable = this.getTable(rowWithForeign.foreign.table.getTable());
                    const constraintId = `fk_${rowWithForeign.foreign.field}_${foreignTable}`;
                    const foreignQuery = `FOREIGN KEY ("${rowWithForeign.foreign.field}") REFERENCES "${foreignTable}" ("${rowWithForeign.foreign.field}")`;
                    const fullQuery = `ALTER TABLE "${this.getTable(tableName)}" ADD CONSTRAINT ${constraintId} ${foreignQuery}`;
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

                        const allOldKey = await this._query(`SELECT DISTINCT "${local}" FROM "${this.getTable(tableName)}"`);
                        const allOldValues = allOldKey.rows.map((row: any) => row[local]);
                        this.log(`${lp}: Found ${allOldValues.length} distinct values on table`);

                        const allNewKey = await this._query(`SELECT DISTINCT "${newForeignData.field}" FROM "${this.getTable(newForeignData.table.getTable())}"`);
                        const allNewValues = allNewKey.rows.map((row: any) => row[newForeignData.field]);
                        this.log(`${lp}: Found ${allNewValues.length} distinct values on new foreign table "${newForeignData.table.getTable()}"`);

                        const difference = allOldValues.filter((item: any) => !allNewValues.includes(item));

                        if (difference.length > 0) {
                            this.log(`${lp}: There are ${difference.length} values that do not exist in the new foreign table: ${difference}`);
                            throw new Error(`Cannot update foreign key for ${lp} - some values do not exist in the new foreign table`);
                        }

                        this.log(`${lp}: All expected values exist in the new foreign table, we can proceed.`);

                        const constraintId = `fk_${newForeignData.field}_${this.getTable(newForeignData.table.getTable())}`;
                        const foreignQuery = `FOREIGN KEY ("${newForeignData.field}") REFERENCES "${this.getTable(newForeignData.table.getTable())}" ("${newForeignData.field}")`;
                        const newConstraint = `"${constraintId}" ${foreignQuery}`;
                        const query = `ALTER TABLE "${this.getTable(tableName)}" DROP CONSTRAINT "${oldForeignData.id}", ADD CONSTRAINT ${newConstraint};`;

                        await this._query(query);
                        this.log(`${lp}: Foreign key sucessfully updated`);
                    }
                } else if (!oldForeignData && newForeignData) {
                    const constraintId = `fk_${newForeignData.field}_${this.getTable(newForeignData.table.getTable())}`;
                    const foreignQuery = `FOREIGN KEY ("${newForeignData.field}") REFERENCES "${this.getTable(newForeignData.table.getTable())}" ("${newForeignData.field}")`;
                    const newConstraint = `"${constraintId}" ${foreignQuery}`;
                    const fullQuery = `ALTER TABLE "${this.getTable(tableName)}" ADD CONSTRAINT ${newConstraint}`;
                    await this._query(fullQuery);
                }
            }
        }
        // create indexes
        for (const index of indexes) {
            const autoName = index.fields.join("_");
            const indexName = `${tableName}_${index.name || autoName}_idx`;
            const checkIndexQuery = `SELECT to_regclass($1) as index_name`;

            const indexResult = await this._query(checkIndexQuery, [`public."${indexName}"`]);

            if (!indexResult.rows[0].index_name) {
                const fieldsList = index.fields.map(f => `"${f}"`).join(", ");
                const uniqueStr = index.unique ? "UNIQUE" : "";
                const createIndexQuery = `CREATE ${uniqueStr} INDEX "${indexName}" ON public."${this.getTable(tableName)}" (${fieldsList})`;
                this.log(`Creating ${uniqueStr ? 'unique ' : ''}index ${indexName} on table ${tableName}`);
                await this._query(createIndexQuery);
            }
        }
    }

    async close() {
        const connection = this.connection;
        this.connection = null;
        if (connection) {
            return connection.end();
        }
    }

    async insert(tableName: string, tableFields: Fields, insertData: NestedObject) {
        let query = "INSERT INTO \"" + this.getTable(tableName) + "\" (";

        const fieldList: string[] = [];
        const valueList: any[] = [];
        const valueKeys: string[] = [];

        Object.keys(insertData).forEach((key, index) => {
            const value = insertData[key];
            fieldList.push(`"${key}"`);
            valueList.push(value);
            valueKeys.push("$" + (index + 1));
        });

        let overrideValueString = '';
        let overrideValueKey = null;
        // we assume the model has already done the job of verifying the user
        // actually wants this to happen.
        for (const key in insertData) {
            const fieldData = tableFields[key];
            if (fieldData.meta?.includes(FIELD_META.AUTO)) {
                overrideValueString = 'OVERRIDING SYSTEM VALUE';
                overrideValueKey = key;
            }
        }

        query += fieldList.join(", ") + ") " + overrideValueString + " VALUES(" + valueKeys.join(", ") + ") RETURNING id";

        const result = await this._query(query, valueList);

        // if we did an override then we need to reset the auto key
        if (overrideValueKey) {
            await this._query(`SELECT setval(pg_get_serial_sequence('${this.getTable(tableName)}', '${overrideValueKey}'), COALESCE(MAX(${overrideValueKey}), 1)) FROM "${this.getTable(tableName)}";`);
        }
        return result.rows[0].id;
    }

    async insertMany(tableName: string, tableFields: Fields, insertData: NestedObject[]) {
        let query = "INSERT INTO \"" + this.getTable(tableName) + "\" (";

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
        let index = 1;
        for (const row of insertData) {
            const valueKeys: string[] = [];
            for (const key of fieldList) {
                const value = row[key];
                valueList.push(value || null);
                valueKeys.push("$" + (index++));
            }
            valuesRows.push("(" + valueKeys.join(", ") + ")");
        }

        query += fieldList.map(k => `"${k}"`).join(", ") + ") VALUES " + valuesRows.join(',') + " RETURNING id";

        const result = await this._query(query, valueList);
        return result.rows.map(row => row.id);
    }

    async search(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject, order?: OrderObj, limit?: number, offset?: number) {
        try {
            let query = "SELECT * FROM \"" + tableName + "\"";

            let { where, values, questionCount } = PostgresConnection._getWhere(whereClause, fields);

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
                    orderList.push(`"${field}" ${directionStr}`);
                    //values.push(field);
                }
                query += " ORDER BY " + orderList.join(", ");
            } else {
                query += " ORDER BY id asc";
            }

            if (limit) {
                query += " LIMIT $" + (questionCount + 1);
                questionCount ++;
                values.push(limit.toString());
            }

            if (offset) {
                query += " OFFSET $" + (questionCount + 1);
                questionCount ++;
                values.push(offset.toString());
            }

            const results = await this._query(query, values);

            PostgresConnection._processRows(fields, results.rows);
            return results.rows;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run search against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async count(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject) {
        try {
            let query = "SELECT COUNT(*) as \"count\" FROM \"" + tableName + "\"";

            let { where, values } = PostgresConnection._getWhere(whereClause, fields);

            if (where.length > 0) {
                query += " WHERE " + where;
            }

            const results = await this._query(query, values);

            return results.rows[0].count;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run count against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async update(tableName: string, id: number, update: NestedObject) {
        let query = "UPDATE \"" + this.getTable(tableName) + "\" SET ";

        const fieldRows: string[] = [];
        const values = [];
        let counter = 1;
        Object.keys(update).forEach((key) => {
            fieldRows.push(`"${key}" = $${counter}`);
            counter ++;
            values.push(update[key]);
        });

        query += fieldRows.join(", ");
        query += " WHERE id = $" + counter;
        values.push(id);

        await this._query(query, values);
    }

    async delete(tableName: string, id: number) {
        const query = "DELETE FROM \"" + this.getTable(tableName) + "\" WHERE id = $1";
        await this._query(query, [id]);
    }
}