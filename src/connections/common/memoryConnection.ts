import { FIELD_META, FIELD_TYPE, Fields, IndexSettings, NestedObject, ORDER, OrderObj } from '../../types';
import { difference } from '../../utils';
import { NestedWhere, WHERE_TYPE, WhereBuilder } from '../../whereBuilder';
import { Connection } from './connection';
import { doesRowMatchClause } from './helpers';

type MemoryData = {
    [tableName: string]: {
        fields: Fields,
        rows: any[],
        auto: {
            [field: string]: number,
        },
    },
};

export default class MemoryConnection extends Connection {
    private static memoryData: MemoryData = {};
    createConnection() {}

    async initializeTable(tableName: string, fields: Fields, indexes: IndexSettings[] = []) {
        if (!MemoryConnection.memoryData[tableName]) {
            MemoryConnection.memoryData[tableName] = {
                fields,
                rows: [],
                auto: {},
            };
        }

        // let's see if we added any fields
        const tableData = MemoryConnection.memoryData[tableName];
        const oldFields = tableData.fields;
        const newFieldNames = difference<string>(Object.keys(fields), Object.keys(oldFields));

        MemoryConnection.memoryData[tableName].fields = fields;

        for (const newFieldName of newFieldNames) {
            const newFieldData = fields[newFieldName];
            // we need to handle if there are existing rows
            if (tableData.rows.length > 0) {
                // in this case, if our field is required, and there's no default that's an error
                if (newFieldData.meta?.includes(FIELD_META.REQUIRED) && newFieldData.default === undefined) {
                    throw new Error(`Table ${tableName} field ${newFieldName} is required but provides no default. Unable to update existing rows`);
                }

                // if we got here, we just need to update the rows in case of a default
                if (newFieldData.default !== undefined) {
                    for (const row of tableData.rows) {
                        row[newFieldName] = newFieldData.default;
                    }
                }
            }
        }
    }

    async reset() {
        MemoryConnection.memoryData = {};
    }

    async insert(tableName: string, tableFields: Fields, insertData: NestedObject): Promise<number> {
        if (!MemoryConnection.memoryData[tableName]) {
            throw new Error(`Model ${tableName} has not been intialized`);
        }

        const data = MemoryConnection.memoryData[tableName];

        let newObj: NestedObject = {};
        let newId = null;
        
        for (const tableField in tableFields) {
            const fieldData = tableFields[tableField];
            // use field default or fallback to null, the insertData will override
            newObj[tableField] = fieldData.default || null;
            if (fieldData.meta?.includes(FIELD_META.AUTO)) {
                if (!data.auto[tableField]) {
                    data.auto[tableField] = 1;
                }
                if (insertData[tableField]) {
                    newId = insertData[tableField];
                    data.auto[tableField] = Math.max(newId + 1, data.auto[tableField]);
                } else {
                    newObj[tableField] = data.auto[tableField];
                    newId = data.auto[tableField];
                    data.auto[tableField] += 1;
                }
            }
        }

        if (newId === null) {
            throw new Error('could not generate id');
        }

        for (const field in insertData) {
            const fieldData = tableFields[field];
            if (
                fieldData.type === FIELD_TYPE.STRING &&
                fieldData.size &&
                insertData[field] !== null &&
                insertData[field].length > fieldData.size
            ) {
                throw new Error(`Field "${field} received data of size ${insertData[field].length}, but expected data of at most length ${fieldData.size}`);
            }

            const foreign = fieldData.foreign;
            if (foreign) {
                const allData = await foreign.table.search({});
                const allDataForColumn = allData.map((row: any) => {
                    return row[foreign.field];
                });

                if (!allDataForColumn.includes(insertData[field])) {
                    throw new Error(`Failing foreign key constraint on field '${field}: Value '${insertData[field]}' does not exist in foreign table`);
                }
            }

            if (insertData[field] === undefined) {
                throw new Error(`Cannot insert value "undefined" into "${field}"`);
            }
        }
        
        newObj = {
            ...newObj,
            ...insertData,
        };
        
        data.rows.push(newObj);

        return newId;
    }

    async insertMany(tableName: string, tableFields: Fields, insertData: NestedObject[]): Promise<number[]> {
        if (!MemoryConnection.memoryData[tableName]) {
            throw new Error(`Model ${tableName} has not been intialized`);
        }

        const data = MemoryConnection.memoryData[tableName];

        let newIds = [];
        
        for (let i=0;i<insertData.length;i++) {
            const row = insertData[i];
            let newObj: NestedObject = {};
            let newId;
            for (const tableField in tableFields) {
                const fieldData = tableFields[tableField];
                // use field default or fallback to null, the insertData will override
                newObj[tableField] = fieldData.default || null;
                if (fieldData.meta?.includes(FIELD_META.AUTO)) {
                    if (!data.auto[tableField]) {
                        data.auto[tableField] = 1;
                    }
                    newObj[tableField] = data.auto[tableField];
                    newId = data.auto[tableField];
                    newIds.push(newId);
                    data.auto[tableField] += 1;
                }
            }

            if (newId === null) {
                throw new Error(`Row ${i} could not generate id`);
            }

            for (const field in row) {
                const fieldData = tableFields[field];
                if (
                    fieldData.type === FIELD_TYPE.STRING &&
                    fieldData.size &&
                    row[field] !== null &&
                    row[field].length > fieldData.size
                ) {
                    throw new Error(`Field "${field} received data of size ${row[field].length}, but expected data of at most length ${fieldData.size}`);
                }

                const foreign = fieldData.foreign;
                if (foreign) {
                    const allData = await foreign.table.search({});
                    const allDataForColumn = allData.map((row: any) => {
                        return row[foreign.field];
                    });

                    if (!allDataForColumn.includes(row[field])) {
                        throw new Error(`Failing foreign key constraint on field '${field}: Value '${row[field]}' does not exist in foreign table`);
                    }
                }

                if (row[field] === undefined) {
                    throw new Error(`Cannot insert value "undefined" into "${field}"`);
                }
            }

            newObj = {
                ...newObj,
                ...row,
            };
        
            data.rows.push(newObj);
        }

        return newIds;
    }

    async search(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject, order?: OrderObj, limit?: number, offset?: number): Promise<any[]> {
        try {
            let matching = [];

            const startRow = offset || 0;

            if (!MemoryConnection.memoryData[tableName]) {
                throw new Error(`Model ${tableName} has not been intialized`);
            }

            const data = MemoryConnection.memoryData[tableName];
            for (let i=startRow;i<data.rows.length;i++) {
                const obj = data.rows[i];
                const matches = await doesRowMatchClause(whereClause, obj, fields, async (nested: NestedWhere) => {
                    const rows = await this.search(nested.externalTable, {}, nested.where);
                    return rows.map((row) => {
                        return row[nested.externalField] ?? null;
                    });
                });

                if (matches) {
                    matching.push({...obj});
                }
            }

            if (order) {
                matching.sort((a, b) => {
                    for (const field in order) {
                        const direction = order[field];

                        if (
                            (direction === ORDER.ASC && a[field] < b[field]) ||
                            (direction === ORDER.DESC && a[field] > b[field])
                        ) {
                            return -1;
                        }

                        if (
                            (direction === ORDER.ASC && a[field] > b[field]) ||
                            (direction === ORDER.DESC && a[field] < b[field])
                        ) {
                            return 1;
                        }
                    }

                    return 0;
                });
            }

            if (limit) {
                matching = matching.slice(0, limit);
            }

            return matching;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run search against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async delete(tableName: string, id: number) {
        if (!MemoryConnection.memoryData[tableName]) {
            throw new Error(`Model ${tableName} has not been intialized`);
        }

        const data = MemoryConnection.memoryData[tableName];
        for (let i=0;i<data.rows.length;i++) {
            const obj = data.rows[i];
            if (obj.id == id) {
                data.rows.splice(i, 1);
                break;
            }
        }
    }

    async count(tableName: string, fields: Fields, whereClause: WhereBuilder | NestedObject): Promise<number> {
        try {
            const rows = await this.search(tableName, fields, whereClause);
            return rows.length;
        } catch (error: unknown) {
            if (error instanceof Error) {
                throw new Error(`Cannot run count against ${tableName}: ${error.message}. Where clause is ${JSON.stringify(whereClause, null, 4)}`);
            }

            throw error;
        }
    }

    async update(tableName: string, id: number, update: NestedObject, tableFields: Fields): Promise<number> {
        for (const field in update) {
            const fieldData = tableFields[field];
            if (
                fieldData.type === FIELD_TYPE.STRING &&
                fieldData.size &&
                update[field] !== null &&
                update[field].length > fieldData.size
            ) {
                throw new Error(`Field "${field} received data of size ${update[field].length}, but expected data of at most length ${fieldData.size}`);
            }

            const foreign = fieldData.foreign;
            if (foreign) {
                const allData = await foreign.table.search({});
                const allDataForColumn = allData.map((row: any) => {
                    return row[foreign.field];
                });

                if (!allDataForColumn.includes(update[field])) {
                    throw new Error(`Failing foreign key constraint on field '${field}: Value '${update[field]}' does not exist in foreign table`);
                }
            }
        }

        if (!MemoryConnection.memoryData[tableName]) {
            throw new Error(`Model ${tableName} has not been intialized`);
        }

        const data = MemoryConnection.memoryData[tableName];
        for (let i=0;i<data.rows.length;i++) {
            const obj = data.rows[i];
            if (obj.id == id) {
                Object.keys(update).forEach((key) => {
                    obj[key] = update[key];
                });
                break;
            }
        }

        return id;
    }
}