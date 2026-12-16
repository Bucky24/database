# @bucky24/database
A simple model system for node that allows connecting to multiple types of data source.

If you've found this, there are probably better modules for this with lots of fancy bells and whistles. I built this because I was bored but not bored enough to actually look up and learn any of those other modules.

# Frontend

This module can be used in the browser. Only the `MemoryConnection` is available. To use, import from `@bucky24/database/client`. All other functions should work as expected. Note that if you have any models you are sharing between server and client, they _must_ import from `@bucky24/database/client` otherwise you'll have build problems with your client. Basically if you're planning to share, then you should use `@bucky24/database/client` in all cases except for the one file where your server connection is setup. That one can import from `@bucky24/database` to get the server connections.

NOTE: You may see a warning 

```The current file is a CommonJS module whose imports will produce 'require' calls; however, the referenced file is an ECMAScript module and cannot be imported with 'require'.```

In your model files. To fix this, you can use

```// @ts-expect-error - ESM/CJS interop false positive```

These will affect your TS build but do not prevent either server or client from operating as expected.

# Usage

There are two steps to using the module. The first is to setup a connection, and the second is to create models to actually manipulate the data. You can do these in the same file or different ones. See the examples for examples.

## Connection

Supports JSON file, MySQL, Postgres, and in memory connections. While you can create a Connection directly, it's recommended to call one of the helper methods.

### Connection.fileConnection

Creates a connection to a flat file (_not_ a sqlite file). Returns a Promise that resolves to the connection.

| Param | Type | Description |
|---|---|---|
| data directory | String | A file path indicating where to place the data files |

Example:

```
const connection = await Connection.fileConnection(path.join(__dirname, "cache"));
```

### Connection.memoryConnection

Creates a connection that writes to in-memory. This is useful when running tests or other situations where you don't need the database to persist.

ALL DATA IS LOST WHEN YOUR APPLICATION EXITS

Example:

```
const connection = await Connection.memoryConnection();
```

### Connection.mysqlConnection

Creates a connection to a mysql database. Returns a Promise that resolves to the connection.

*NOTE*: In order to use mysql you must have the mysql2 module installed. This project has been tested with version 2 of mysql2.

| Param | Type | Description |
|---|---|---|
| connectionObject | Object | An object containing the following keys: "password", "username", "host", "database", or "url", which is a standard MySQL Url string (if "url" is passed all other keys are ignored) |

Examples:

```
const connection = await Connection.mysqlConnection({
    host: 'localhost',
    username: 'user',
    password: 'secretpassword',
    database: 'app_database',
});

const connection = Connection.mysqlConnection({
    url: "mysql://user:secretpassword@localhost/app_database",
});
```

### Connection.postgresConnection

Creates a connection to a postgres database. Returns a Promise that resolves to the connection.

*Note:* In order to use postgres you must have the pg module installed. This project has been tested on version 8 of pg.

| Param | Type | Description |
|---|---|---|
| connectionObject | Object | An object containing the following keys: "password", "username", "host", "database", "port", or "url", which is a standard PostgreSQL URL string (if "url" is passed all other keys are ignored) |

Examples:

```
const connection = await Connection.postgresConnection({
    host: 'localhost',
    usern 'user',
    password: 'secretpassword',
    database: 'app_database',
    port: 3211
});

const connection = Connection.postgresConnection({
    url: "postgresql://user:secretpassword@localhost:3211/app_database",
});
```

### Connection.setDefaultConnection

This method takes in a Connection and sets it as the default connection for all models to use going forward. Note that this affects previously created models as well.

| Param | Type | Description |
|---|---|---|
| connection | Connection | Connection to set as the new default connection |

Example:

```
Connection.setDefaultConnection(connection);
```

### Connection.getDefaultConnection

This method returns the currently set default connection.

Example:

```
const connection = Connection.getDefaultConnection();
```

### close

This method closes a current connection

```
const connection = Connection.getDefaultConnection();
await connection.close();
```

## Model

Models contain the code to actually setup and manipulate data.

### Model.create

Allows creating a new Model for use in your program. It's recommended that you create these as singletons. The following parameters must be passed in as a settings object.

| Param | Type | Description |
|---|---|---|
| table | String | Name of the table to manipulate |
| fields | Object | Keys being the name of the field, and values being a Field object |
| indexes | Object[] | An array of IndexSettings objects

Note that the Model will automatically add an "id" field with type of FIELD_TYPE.INT that is a required auto-increment field. You can override this field if you desire.

This method takes an optional generic-if given, this will correctly type all the methods. If included, the type should include the `id` field, it is not added automatically.

```
const model = Model.create<MyType>(...);
```

Also note that you must call `init` on the new Model and wait for it to finish before you can use the model. This ensures that all tables exist in the chosen data system.

#### Field

A Field is an object with the following parameters:

| Param | Type | Description |
|---|---|---|
| type | FIELD_TYPE | Type of the field. Required |
| meta | Array | Array of FIELD_META. Optional |
| size | Int | Size of the field. Used with FIELD_TYPE.STRING. Optional |
| foreign | ForeignKey | Data for any foreign key connections. Optional |
| default | Any | Used as the default value for the field. Optional |

*Note:* The foreign keys must be added as the field is. The system does not know how to add them to an already existing field.

Example:

```
const tableModel = Model.create({
    table: "sample_table",
    fields: {
        field1: {
            type: FIELD_TYPE.STRING,
            meta: [FIELD_META.REQUIRED, FIELD_META.AUTO],
            size: <optional number, only used for the STRING type>
        },
    },
});
```

#### ForeignKey

A ForeignKey is data that tells the Model how to create a foreign key relationship.

| Param | Type | Description |
|---|---|---|
| table | Model | Model instance of the table to connect to. Required |
| field | String | Field on foreign table to connect to. Required |

#### FIELD_TYPE

The values of FIELD_TYPE are:

| Name | Description |
|---|---|
| INT | Integer value |
| STRING | Open length text value |
| BIGINT | Larger integer value |
| JSON | Open length text value that contains JSON data |
| BOOLEAN | Boolean data |
| FLOAT | Floating point data | 

#### FIELD_META

The values of FIELD_META are:

| Name | Description |
|---|---|
| AUTO | Indicates this field is an auto-increment field. There should only be one of these. |
| REQUIRED | Indicates the given field is required (inserts that do not contain this field will fail and updates that set it to null will fail) |
| FILTERED | Indicates the given field shouldn't be exposed to clients and should be filtered out upon request. |

#### INDEXES
Optional. A model can be given indexes on one or more fields for query efficiency customization.  

*NOTE*: Indexes will NOT work with a file connection.  They can only be used with a MySQL or a postgres connection

When creating a model, the indexes property is an array of IndexSettings objects.  
The properties of those IndexSettings objects are:

| Name | Type   | Description |
|------|--------|-------------|
| name | String | Optional. If not provided, the index will be given an auto-generated name that includes the table name, followed by the field name, and ending with "idx" (all separated by underscores). |  
| fields | Array of Strings | An array of strings representing the name of the field(s) that the index will use.  The strings must match corresponding field names exactly or an error will be thrown when initializing the model | 
| unique | Boolean | Optional. Defaults to false. Determines if the field or combination of fields being used by the index will enforce uniqueness


#### ORDER

The values of ORDER are:

| Name | Description |
|---|---|
| ASC | Indicates it should be ordered ascending |
| DESC | Indicates that it should be ordered descending |

### init

The `init` method performs the work to setup the table with given fields in your chosen database. It returns a promise that must resolve before any other methods are safe to call.

### get

The get method takes in an ID and returns the data object associated with that ID (if it exists).

| Param | Type | Description |
|---|---|---|
| id | Integer | ID of the object to retrieve. Required |

Example:

```
const object = await tableModel.get(obj_id);
```

### search

The search method takes in a query to search for and returns all objects that match (or an empty array if there are none).

| Param | Type | Description |
|---|---|---|
| query | Object | An object with keys being the fields to look for and values being the expected value. Required |
| order | Object | An object with keys being the fields to order by and values being one of ORDER. Note these fields are not escaped due to a limitation in `node-mysql`. Optional |
| limit | Integer | Indicates how many results to return. Optional |
| offset | Integer | Indicates how many results should be skipped. Optional. Note MySQL does not allow an offset without a limit. |

Example:

```
const objects = await tableModel.get({
    field1: 5,
});
```

### count

The count method takes in a query to search for and returns the total number of rows that matched.

| Param | Type | Description |
|---|---|---|
| query | Object | An object with keys being the fields to look for and values being the expected value. Required |

Example:

```
const numberOfRows = await tableModel.count({
    field1: 5,
});
```

### insert

The insert method inserts a new object into the data store, returning the newly generated auto-incremented id. At this time it does not return other auto-incremented values.

| Param | Type | Description |
|---|---|---|
| data | Object | An object with keys being the fields and values being the value to insert. Required |
| settings | InsertSettings | An optional object with settings |

Example:

```
const new_id = await tableModel.insert({
    field1: 5,
}, {
    allowAutoInsert: false, // not needed as a rule, used as example
});
```

### insertMany

The `insertMany` method inserts many new objects into the data store. It is intended for performance improvements for large amounts of data. It returns a list of all inserted ids.

| Param | Type | Description |
|---|---|---|
| data | Object[] | A list of objects with keys being the fields and values being the value to insert. Required |
| settings | InsertSettings | An optional object with settings |

Example:

```
const new_ids = await tableModel.insertMany([
    {
        field1: 5,
    },
    {
        field1: 6,
    },
], {
    allowAutoInsert: false, // not needed as a rule, used as example
});
```

### update

The update method takes in an id and object, making changes to the object in the data store.

| Param | Type | Description |
|---|---|---|
| id | Integer | The ID of the object to update. Required |
| data | Object | An object with keys being the fields and values being the value to update. Setting a field to null will attempt to remove that field from the data store (or set it to null, whichever is more appropriate). Required |

Example:

```
await tableModel.update(obj_id, {
    field1: 5,
});
```

### delete

The delete method takes in an id and removes it if it exists.

| Param | Type | Description |
|---|---|---|
| id | Integer | The ID of the object to remove. Required |

Example:

```
await tableModel.remove(obj_id);
```

### filterForExport

This method takes in a data object and returns a new object with all appropriate fields (fields with the `FILTERED` meta tag) removed. This can be used for prepping data to be returned from an API call or logged. It does not need to be called on an object that came from a Model call, but can be called on any plain JS object.

Example:

```
const userModel = Model.create({
    table: "user",
    fields: {
        password: {
            meta: [FIELD_META.REQUIRED, FIELD_META.FILTERED],
        },
        email: {
            meta: [FIELD_META.REQUIRED],
        },
    },
});
const userObject = {
    password: 'a_password_hash',
    email: 'test@test.com',
};
const filteredUserObject = userModel.filterForExport(userObject);

// at this point the password has been removed
console.log(filteredUserObject);
```

### Table Changes

If you need to add new fields to a Model, all you have to do is add them to the list. The system will automatically add the new columns the next time `init` is called.

### CRUD Methods

Each table has the capability to generate CRUD methods via Express. The following routes are created:

```
POST /table
PUT /table
GET /table
GET /table/:id
```

Where `table` is the name of the database table for the model.

To create these methods, the `createCrudApis` method can be called, with the following parameters:

| Param | Type | Description |
|---|---|---|
| app | Express App | The Express App or Router to add the new apis to |
| options | CrudOptions | An options array. Optional |

#### CrudOptions

| Key | Type | Description |
|---|---|---|
| middleware | Function | Function[] | A singular or array of functions confirming to Express Middleware |

### Types

#### InsertSettings

Contains various settings to modify how insert works.

| Key | Type | Description |
| -- | -- |
| allowAutoInsert | boolean | If set, permits AUTO fields to be inserted directly |


## WhereBuilder

The `WhereBuilder` is a flexible way to define more complex queries. You can use its interface to create complex `where` clauses that aren't possible with the normal `search` functions.

### Use

To use `WhereBuilder`, you can create a new instance of it using the `new` function:

```
$results = await SomeModel.search(WhereBuilder.new().compare(...));
```

### Methods

#### new

This method creates a new instance of WhereBuilder. You can use the `new` keyword as well, but this method returns the new instance so that you can chain other methods onto it.

Example:

```
WhereBuilder.new()
```

#### compare

This method adds a comparison on a single field and a value or array of values.

| Param | Type | Description |
| -- | -- | -- |
| field | String | The field name to compare |
| operator | WHERE_COMPARE | The comparison operator to use |
| value | WhereArithmaticValue | The value to compare on |

*Note* If the operator is `EQ` or `NE`, the `value` can be an array.

```
WhereBuilder.new()
    .compare("field", WHERE_COMPARE.EQ, 5)
    .compare("field2", WHERE_COMPARE.GT, 10)
```

#### and

This method allows adding an `AND` check into the builder.

*Note* A `WhereBuilder` acts as an `and` type by default, to allow multiple comparisons (and to mimic the default of passing a normal object into `search`)

| Param | Type | Description |
| -- | -- | -- |
| callback | Function | This callback function will be called with a `WhereBuilder` as its first argument.

```
WhereBuilder.new()
    .and((builder) => {
        builder.compare("field", WHERE_COMPARE.EQ, 5)
            .compare("field2", WHERE_COMPARE.NE, 10)
    });

#### or

This method allows adding an `OR` check into the builder.

| Param | Type | Description |
| -- | -- |
| callback | Function | This callback function will be called with a `WhereBuilder` as its first argument.

```
WhereBuilder.new()
    .or((builder) => {
        builder.compare("field", WHERE_COMPARE.EQ, 5)
            .compare("field2", WHERE_COMPARE.NE, 10)
    });

#### nested

The nested method allows a subquery to be used to generate a given value to be compared against a field on the main table (using an IN clause)

| Param | Type | Description |
| -- | -- | -- |
| externalTable | String | The external table for the nested query |
| localField | String | The field on the local table to compare the results of the subquery against |
| externalField | String | The field on the external table to return data to compare against |
| where: | WhereBuilder | The search on the external table to filter results |
| invert | Boolean | If true, uses a NOT IN clause instead of an IN clause |

#### in

This method allows the WhereBuilder to check if a field's value is contained inside an array (using an IN clause)

| Param | Type | Description |
| -- | -- | -- |
| field | String | The field name to check |
| value | Any[] | A list of values to check against |

### Types

#### WhereArithmaticValue

The `WhereArithmaticValue` can be a standard value, like string, numeric, boolean, or null. It can also reference another field in the table by using the pattern `field.field_name`

It can also be an arithmatic value, which is an object containing the following properties:

| Property | Type | Description |
| -- | -- |
| left | WhereArithmaticValue | The left value for the expression |
| operator | WHERE_ARITHMATIC | The operation to perform |
| right | WhereArithmaticValue | The right value for the expression |

#### WHERE_ARITHMATIC

| Type |
| -- |
| PLUS |
| MINUS |
| TIMES |
| DIVIDE |

#### WHERE_COMPARE

| Type | Notes |
| -- | -- |
| EQ | |
| NE | |
| LT | |
| LTE | |
| GT | |
| GTE | |
| LIKE | Only works on fields of type STRING |

## MigrationHandler

The `MigrationHandler` provides a way to run one-off data migrations on your database.

The expected flow when using this system is as follows:
* Setup and register default connection
* Create and intialize database tables
* Register migrations
* Run migrations

### registerMigration

This method takes in a migration name and a callback that will be called when the migration is run. Migrations only run once, and use the name as a unique key.

| Param | Description |
| -- | -- |
| name | The name of the migration. Should be unique. |
| cb | The callback to run when the migration is executed. Will be called only once. |

Example:

```
MigrationHandler.registerMigration("update_user_data", async () => {
    await userModel.update(USER_ID, {
        date_joined: Date.now(),
    });
});
```

### runMigrations

This method instructs the `MigrationHandler` to run any migrations that have not already run on the database.

NOTE: This method expects that a default connection is set, and that all tables are already initialized.

This method takes in no parameters, but does return a `Promise` that you should await before continuing with server startup.

## Misc

### setLog

This method takes in a boolean and disables or enables logs. This can be helpful if you want to ignore logs for tests.