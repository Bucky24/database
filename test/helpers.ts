import assert from "assert";

export const assertThrows = async (fn: Function, message?: string, strict: boolean = true) => {
    let error: Error | null = null;
    try {
        await fn();
    } catch (e: any) {
        error = e;
    }
    
    assert(error !== null);
    if (message && error) {
        if (strict) {
            assert.strictEqual(error.message, message);
        } else {
            assert(error.message.includes(message));
        }
    }
}