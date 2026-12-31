import { SIGN_TIMEOUT } from './constants';
import state from './state';

// --- Unique callback ID generator (avoid global callback conflicts) ---
let _cbId = 0;
function genCallbackId(prefix) {
    return `__${prefix}_${++_cbId}_${Date.now()}__`;
}

// --- Settled promise helper with timeout & auto-cleanup ---
// The App reports a failure by calling window.onerror with a message. While requests wait for it
// that handler is ours: a failure ends the newest request. A page error (which the browser
// reports with its source and position, where the App gives none), and any call when no request
// waits, goes on to the handler ours took the place of.
const waiting = []; // what fails each request waiting for the App, newest last
let ours = null;    // { handler, below }: our window.onerror and the one it took the place of

// A new handler each time, so that one the page has kept (an error monitor that wraps it, say)
// goes on passing page errors to the handler that was below it then
function takeOver() {
    const below = window.onerror;
    const handler = function (errMsg, ...pageError) {
        if (!waiting.length || pageError.some(detail => detail != null)) {
            return typeof below === 'function' ? below.call(this, errMsg, ...pageError) : undefined;
        }
        waiting[waiting.length - 1](errMsg);
        return undefined;
    };
    window.onerror = handler;
    return { handler, below };
}

function withNativeCallback(timeoutMs, invokeFn) {
    return new Promise((resolve, reject) => {
        const cbName = genCallbackId('cb');
        const errName = 'onerror';
        let settled = false;

        const cleanup = () => {
            delete window[cbName];
            waiting.splice(waiting.indexOf(fail), 1);
            if (waiting.length) return;
            // The page gets its handler back after the last request, unless it has set a new one
            if (window.onerror === ours.handler) window.onerror = ours.below;
        };

        // Listed, and our handler in place, before anything can end the request.
        // A handler the page has set since ours was put there is the page's own from now on
        waiting.push(fail);
        if (!ours || window.onerror !== ours.handler) ours = takeOver();

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('Request timed out.'));
        }, timeoutMs);

        window[cbName] = function (result) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            cleanup();
            resolve(result);
        };

        function fail(err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(err);
        }
        // A bridge call that throws ends the request at once, like an error reported by the App
        try {
            invokeFn(cbName, errName);
        } catch (e) {
            fail(e);
        }
    });
}

// --- Transaction / message signing ---
export function proxySignTransaction(transaction, ...args) {
    const { tronWeb } = state;
    const type = args[1];
    // tronweb takes a private key and options after the transaction; only a function is a callback
    const cb = args.find((arg) => typeof arg === 'function');
    const isString = Object.prototype.toString.call(transaction) === '[object String]';
    let transStr = transaction;
    let signMessageType = '1';

    if (!isString) {
        if (type === 'signMessageV2') {
            signMessageType = '3';
            transStr = transaction.toString();
        } else {
            transStr = JSON.stringify(transaction);
        }
    } else {
        if (type === 'signMessageV2' && tronWeb && tronWeb.utils.isHex(transStr)) {
            signMessageType = '1';
        }
    }

    const promise = withNativeCallback(SIGN_TIMEOUT, (cbName, errName) => {
        if (type === 'signMessageV2') {
            window.iTron.signMessageV2(transStr, cbName, signMessageType);
        } else {
            window.iTron.sign(transStr, cbName);
        }
    });

    return promise.then((sinTransStr) => {
        let signed = sinTransStr;
        if (!isString && type !== 'signMessageV2') {
            try {
                signed = JSON.parse(sinTransStr);
            } catch (e) {
                const parseErr = new Error(`Invalid signed transaction format: ${e.message}`);
                if (cb) { cb(parseErr); return; }
                throw parseErr;
            }
        }
        if (cb) cb(null, signed);
        return signed;
    }, (err) => {
        if (cb) { cb(err); return; }
        throw err;
    });
}

// --- EIP-712 typed data ---
function getEIP712Data(domain, types, value) {
    const domainFieldTypes = {
        name: 'string',
        version: 'string',
        chainId: 'uint256',
        verifyingContract: 'address',
        salt: 'bytes32',
    };
    const domainFieldNames = ['name', 'version', 'chainId', 'verifyingContract', 'salt'];
    const domainValues = {};
    const domainTypes = [];

    domainFieldNames.forEach((name) => {
        const v = domain[name];
        if (v == null) return;
        domainValues[name] = v;
        domainTypes.push({ name, type: domainFieldTypes[name] });
    });

    return {
        types: { ...types, EIP712Domain: domainTypes },
        domain: domainValues,
        primaryType: state.utils._TypedDataEncoder.getPrimaryType(types),
        message: value,
    };
}

// JSON has no bigint, so typed data holding one is sent with it as a decimal string. That is only
// the same data where the type is an integer, so it is sent only if it still hashes to what the DApp
// asked to sign. A bool is checked by type: '1' hashes like 1n here, but the App cannot read it as a
// bool and signs the data as a plain message instead.
function serializeTypedData(data, types, value) {
    try {
        return JSON.stringify(data);
    } catch (e) {
        const json = JSON.stringify(data, (key, v) => (typeof v === 'bigint' ? v.toString() : v));
        const sent = JSON.parse(json);
        const encoder = state.utils._TypedDataEncoder;
        encoder.from(types).visit(value, (type, v) => {
            if (type === 'bool' && typeof v === 'bigint') throw e;
        });
        if (encoder.hash(sent.domain, types, sent.message) !== encoder.hash(data.domain, types, value)) {
            throw e;
        }
        return json;
    }
}

export function proxySignTypedData(domain, types, value) {
    let transStr;
    // Fail like the App would: with a rejected promise, also when the data cannot be sent at all
    try {
        const data = getEIP712Data(domain, types, value);
        transStr = serializeTypedData(data, types, value);
    } catch (e) {
        return Promise.reject(e);
    }

    return withNativeCallback(SIGN_TIMEOUT, (cbName) => {
        window.iTron.sign(transStr, cbName);
    });
}

// --- Apply sign proxies to a trx object ---
export function applySignProxy(trxObj) {
    trxObj.sign = proxySignTransaction;
    trxObj.signTransaction = proxySignTransaction;
    trxObj.multiSign = proxySignTransaction;
    trxObj.signMessageV2 = function (transaction, ...args) {
        const cb = args.find((arg) => typeof arg === 'function');
        return proxySignTransaction(transaction, cb, 'signMessageV2');
    };
    trxObj._signTypedData = proxySignTypedData;
    trxObj.signTypedData = proxySignTypedData;
}
