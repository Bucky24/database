import { NestedObject } from "./types";

export enum WHERE_TYPE {
    AND='where/and',
    OR='where/or',
    COMPARE='where/compare',
    NESTED='where/nested',
    IN='where/in',
};

export enum WHERE_COMPARE {
    EQ='where/eq',
    NE='where/ne',
    LT='where/lt',
    LTE='where/lte',
    GT='where/gt',
    GTE='where/gte',
    LIKE='where/like',
};

export type NestedWhere = {
    externalTable: string;
    localField: string;
    externalField: string;
    where: WhereBuilder | NestedObject;
    invert?: boolean;
};

export enum WHERE_ARITHMATIC {
    PLUS='where/plus',
    MINUS='where/minus',
    TIMES='where/times',
    DIVIDE='where/divide',
};

export type WhereArithmatic = {
    operator: WHERE_ARITHMATIC,
    left: WhereArithmaticValue,
    right: WhereArithmaticValue,
};

export type WhereArithmaticValue = String | Number | Boolean | WhereArithmatic | null;

export type WhereBuilderValue = WhereArithmaticValue | WhereBuilder | NestedObject | null;

type BuilderFunction = (builder: WhereBuilder) => void;

export type CompareOperation = {
    comparison: WHERE_COMPARE,
    field: string,
    value: any,
    invert?: boolean,
};

export type ExternalCompareOperation = {
    field: string,
    value: any,
    externalField: string,
    table: string,
    invert?: boolean,
}

export type InComparison = {
    field: string,
    value: any[],
    invert?: boolean,
};

export type WhereOperation = CompareOperation | ExternalCompareOperation | InComparison;

export class WhereBuilder {
    private type: WHERE_TYPE;
    private children: WhereBuilder[];
    private operation: WhereOperation | null;

    constructor(type = WHERE_TYPE.AND) {
        this.type = type;
        this.children = [];
        this.operation = null;
    }

    static new(): WhereBuilder {
        return new WhereBuilder();
    }

    and(cb: BuilderFunction) {
        const child = new WhereBuilder(WHERE_TYPE.AND);
        cb(child);
        this.children.push(child);
        return this;
    }

    or(cb: BuilderFunction) {
        const child = new WhereBuilder(WHERE_TYPE.OR);
        cb(child);
        this.children.push(child);
        return this;
    }

    compare(field: string, compare: WHERE_COMPARE, value: WhereArithmaticValue) {
        const child = new WhereBuilder(WHERE_TYPE.COMPARE);
        child.operation = {
            comparison: compare,
            field,
            value,
        };

        this.children.push(child);

        return this;
    }

    in<T>(field: string, list: T[], invert?: boolean) {
        const child = new WhereBuilder(WHERE_TYPE.IN);
        child.operation = {
            field: field,
            value: list,
            invert,
        };

        this.children.push(child);

        return this;
    }

    nested(data: NestedWhere): WhereBuilder {
        const child = new WhereBuilder(WHERE_TYPE.NESTED);
        child.operation = {
            table: data.externalTable,
            field: data.localField,
            externalField: data.externalField,
            value: data.where,
            invert: data.invert,
        };

        this.children.push(child);

        return this;
    }

    // utils
    getAllFields(): string[] {
        let fields: string[] = [];

        // nested will not send its child fields, since they will be on a different table
        if (this.type === WHERE_TYPE.COMPARE || this.type === WHERE_TYPE.NESTED || this.type === WHERE_TYPE.IN) {
            if (this.operation?.field) {
                fields.push(this.operation.field);
            }
        } else if (this.type === WHERE_TYPE.OR || this.type === WHERE_TYPE.AND) {
            for (const child of this.children) {
                const childFields = child.getAllFields();
                fields = fields.concat(childFields);
            }
        }

        // unique
        return Array.from(new Set(fields));
    }

    getType(): string {
        return this.type;
    }

    getOperation(): WhereOperation | null {
        return this.operation;
    }

    getField(): string | undefined {
        return this.getOperation()?.field;
    }

    getTable(): string | undefined {
        const operation = this.getOperation();
        if (!operation || !("table" in operation)) return undefined;
        return operation.table;
    }

    getExternalField(): string | undefined {
        const operation = this.getOperation();
        if (!operation || !("externalField" in operation)) return undefined;
        return operation.externalField;
    }

    getValue(): any {
        return this.getOperation()?.value;
    }

    getComparison(): WHERE_COMPARE | undefined {
        const operation = this.getOperation();
        if (!operation || !("comparison" in operation)) return undefined;
        return (operation as CompareOperation).comparison;
    }

    getChildren(): WhereBuilder[] {
        return this.children;
    }

    getInvert(): boolean | undefined {
        return this.getOperation()?.invert;
    }
}