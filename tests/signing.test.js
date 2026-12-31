import { proxySignTransaction, proxySignTypedData, applySignProxy } from '../src/signing';
import state from '../src/state';
import { SIGN_TIMEOUT } from '../src/constants';

// Set up mock tronWeb in state
beforeEach(() => {
    state.tronWeb = {
        utils: { isHex: (v) => /^(0x)?[0-9a-fA-F]+$/.test(v) },
    };
    state.utils = {
        _TypedDataEncoder: {
            getPrimaryType: (types) => Object.keys(types).filter(k => k !== 'EIP712Domain')[0] || '',
        },
    };

    // Mock iTron on window
    window.iTron = {
        sign: jest.fn((data, cbName) => {
            // Simulate async native callback
            setTimeout(() => {
                if (window[cbName]) window[cbName](data);
            }, 10);
        }),
        signMessageV2: jest.fn((data, cbName, type) => {
            setTimeout(() => {
                if (window[cbName]) window[cbName]('signed_' + data);
            }, 10);
        }),
    };
});

afterEach(() => {
    delete window.iTron;
    // Clean up any leftover callbacks
    Object.keys(window).forEach((key) => {
        if (key.startsWith('__')) delete window[key];
    });
});

describe('proxySignTransaction', () => {
    test('signs a JSON transaction object', async () => {
        const tx = { txID: 'abc123', raw_data: {} };
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName](JSON.stringify({ ...tx, signature: ['sig'] })), 5);
        });

        const result = await proxySignTransaction(tx);
        expect(result).toEqual({ ...tx, signature: ['sig'] });
        expect(window.iTron.sign).toHaveBeenCalledTimes(1);
    });

    test('signs a hex string directly', async () => {
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName]('0xsigned'), 5);
        });

        const result = await proxySignTransaction('0xdeadbeef');
        expect(result).toBe('0xsigned');
    });

    test('signMessageV2 calls iTron.signMessageV2', async () => {
        const result = await proxySignTransaction('hello world', null, 'signMessageV2');
        expect(window.iTron.signMessageV2).toHaveBeenCalledTimes(1);
        expect(result).toBe('signed_hello world');
    });

    test('signMessageV2 with hex string sets type 1', async () => {
        await proxySignTransaction('0xabcdef', null, 'signMessageV2');
        const callArgs = window.iTron.signMessageV2.mock.calls[0];
        expect(callArgs[2]).toBe('1'); // signMessageType
    });

    test('signMessageV2 with non-hex string sets type 3', async () => {
        await proxySignTransaction(12345, null, 'signMessageV2');
        const callArgs = window.iTron.signMessageV2.mock.calls[0];
        expect(callArgs[2]).toBe('3'); // signMessageType
    });

    test('supports callback-style (cb parameter)', async () => {
        const cb = jest.fn();
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName]('0xresult'), 5);
        });

        await proxySignTransaction('0xdata', cb);
        expect(cb).toHaveBeenCalledWith(null, '0xresult');
    });

    test('a signed transaction is handed to the callback too', async () => {
        const tx = { txID: 'abc123', raw_data: {} };
        const signed = { ...tx, signature: ['sig'] };
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName](JSON.stringify(signed)), 5);
        });
        const cb = jest.fn();

        await expect(proxySignTransaction(tx, cb)).resolves.toEqual(signed);
        expect(cb.mock.calls).toEqual([[null, signed]]);
    });

    test('a callback after the private key and options is still found', async () => {
        const tx = { txID: 'abc123' };
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName](JSON.stringify(tx)), 5);
        });
        const cb = jest.fn();

        await proxySignTransaction(tx, false, true, false, cb);
        expect(cb.mock.calls).toEqual([[null, tx]]);
    });

    test('a private key in place of the callback is ignored', async () => {
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName]('0xresult'), 5);
        });
        await expect(proxySignTransaction('0xdata', 'private key')).resolves.toBe('0xresult');

        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window[cbName]('not json'), 5);
        });
        await expect(proxySignTransaction({ txID: 'x' }, 'private key')).rejects.toThrow('Invalid signed transaction format');

        window.iTron.sign = jest.fn(() => {
            setTimeout(() => window.onerror('Sign failed'), 5);
        });
        await expect(proxySignTransaction({ txID: 'x' }, 'private key')).rejects.toBe('Sign failed');
    });

    test('a failure goes to the callback once, with nothing else', async () => {
        window.iTron.sign = jest.fn(() => {
            setTimeout(() => window.onerror('Sign failed'), 5);
        });
        const cb = jest.fn();

        await expect(proxySignTransaction({ txID: 'x' }, cb)).resolves.toBeUndefined();
        expect(cb.mock.calls).toEqual([['Sign failed']]);
    });

    test('rejects on native error', async () => {
        window.iTron.sign = jest.fn((data, cbName) => {
            setTimeout(() => window.onerror('Sign failed'), 5);
        });

        await expect(proxySignTransaction({ txID: 'x' })).rejects.toBe('Sign failed');
    });

    test('uses unique callback names (no global conflicts)', async () => {
        const callbackNames = [];
        window.iTron.sign = jest.fn((data, cbName) => {
            callbackNames.push(cbName);
            setTimeout(() => window[cbName](data), 5);
        });

        await Promise.all([
            proxySignTransaction('0xaa'),
            proxySignTransaction('0xbb'),
        ]);

        expect(callbackNames[0]).not.toBe(callbackNames[1]);
    });

    test('cleans up window callbacks after resolve', async () => {
        const origOnError = window.onerror;
        let capturedCb;
        window.iTron.sign = jest.fn((data, cbName) => {
            capturedCb = cbName;
            setTimeout(() => window[cbName]('ok'), 5);
        });

        await proxySignTransaction('0xdata');
        expect(window[capturedCb]).toBeUndefined();
        expect(window.onerror).toBe(origOnError);
    });

    test.each([
        ['in the order they were made', [0, 1]],
        ['in reverse order', [1, 0]],
    ])('gives the page its error handler back after two requests finish %s', async (name, order) => {
        const pageHandler = jest.fn();
        window.onerror = pageHandler;
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

        const requests = [proxySignTransaction('0xaa'), proxySignTransaction('0xbb')];
        window[cbNames[order[0]]]('first');
        expect(window.onerror).not.toBe(pageHandler); // one is still waiting
        window[cbNames[order[1]]]('second');

        expect(await requests[order[0]]).toBe('first');
        expect(await requests[order[1]]).toBe('second');
        expect(window.onerror).toBe(pageHandler);
        window.onerror = null;
    });

    test('an error reported by the App fails the newest waiting request only', async () => {
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

        const first = proxySignTransaction('0xaa');
        const second = proxySignTransaction('0xbb');
        window.onerror('Sign failed');
        await expect(second).rejects.toBe('Sign failed');

        window[cbNames[0]]('ok');
        expect(await first).toBe('ok');
        expect(window.onerror).toBeNull();
    });

    test('gives the page its error handler back when a waiting request times out', async () => {
        jest.useFakeTimers();
        try {
            const pageHandler = jest.fn();
            window.onerror = pageHandler;
            const cbNames = [];
            window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

            const first = proxySignTransaction('0xaa');
            const second = proxySignTransaction('0xbb'); // never answered
            window[cbNames[0]]('ok');
            expect(await first).toBe('ok');
            expect(window.onerror).not.toBe(pageHandler);

            jest.advanceTimersByTime(SIGN_TIMEOUT);
            await expect(second).rejects.toThrow('Request timed out.');
            expect(window.onerror).toBe(pageHandler);
            expect(window[cbNames[1]]).toBeUndefined();
        } finally {
            window.onerror = null;
            jest.useRealTimers();
        }
    });

    test('a page error while a request waits goes to the page, not to the request', async () => {
        const pageHandler = jest.fn(() => true);
        window.onerror = pageHandler;
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

        const first = proxySignTransaction('0xaa');
        const second = proxySignTransaction('0xbb');
        window[cbNames[0]]('first');
        expect(await first).toBe('first');

        // The browser reports a page error with its source and position
        const error = new Error('page bug');
        expect(window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error)).toBe(true);
        expect(pageHandler).toHaveBeenCalledWith('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error);

        window[cbNames[1]]('second');
        expect(await second).toBe('second');
        expect(window.onerror).toBe(pageHandler);
        window.onerror = null;
    });

    test('a page error is ignored when the page has no handler', async () => {
        let capturedCb;
        window.iTron.sign = jest.fn((data, cbName) => { capturedCb = cbName; });

        const request = proxySignTransaction('0xaa');
        expect(window.onerror('Script error.', '', 0, 0, null)).toBeUndefined();
        window[capturedCb]('ok');
        expect(await request).toBe('ok');
    });

    test('keeps a handler the page sets while requests wait', async () => {
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

        // Set between two requests: the second one takes over again, and it is put back at the end
        const first = proxySignTransaction('0xaa');
        const midway = jest.fn();
        window.onerror = midway;
        const second = proxySignTransaction('0xbb');
        expect(window.onerror).not.toBe(midway);
        window[cbNames[0]]('first');
        window[cbNames[1]]('second');
        expect(await first).toBe('first');
        expect(await second).toBe('second');
        expect(window.onerror).toBe(midway);

        // Set while one request waits and no other follows: left alone
        const third = proxySignTransaction('0xcc');
        const later = jest.fn();
        window.onerror = later;
        window[cbNames[2]]('third');
        expect(await third).toBe('third');
        expect(window.onerror).toBe(later);
        window.onerror = null;
    });

    test('a page handler that wraps ours gets each page error once', async () => {
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });
        const first = proxySignTransaction('0xaa');

        // As an error monitor does: keep the handler it found and call it after its own work
        const found = window.onerror;
        const seen = [];
        window.onerror = function (...args) {
            seen.push(args[0]);
            return found.apply(this, args);
        };
        window[cbNames[0]]('first');
        expect(await first).toBe('first');

        const second = proxySignTransaction('0xbb');
        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, new Error('page bug'));
        expect(seen).toEqual(['Uncaught Error: page bug']);

        // A failure reported by the App still ends the request
        window.onerror('Sign failed');
        await expect(second).rejects.toBe('Sign failed');

        // With no request waiting the monitor is the handler again and still sees an error once
        window.onerror('Uncaught Error: later bug', 'https://dapp/app.js', 3, 4, new Error('later bug'));
        expect(seen).toEqual(['Uncaught Error: page bug', 'Uncaught Error: later bug']);
        window.onerror = null;
    });

    test('a monitor set while a request waits passes on the App failure and the page errors', async () => {
        const pageHandler = jest.fn();
        window.onerror = pageHandler;
        let capturedCb;
        window.iTron.sign = jest.fn((data, cbName) => { capturedCb = cbName; });
        const first = proxySignTransaction('0xaa');

        // It always passes five values on, so the App's message arrives with four empty ones
        const found = window.onerror;
        const monitor = jest.fn((message, source, lineno, colno, error) => found(message, source, lineno, colno, error));
        window.onerror = monitor;

        window.onerror('cancle');
        await expect(first).rejects.toBe('cancle');
        expect(pageHandler).not.toHaveBeenCalled();
        expect(window.onerror).toBe(monitor);

        // With no request waiting, a page error still reaches the page's first handler through it
        const error = new Error('page bug');
        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error);
        expect(monitor).toHaveBeenCalledTimes(2);
        expect(pageHandler).toHaveBeenCalledTimes(1);
        expect(pageHandler).toHaveBeenCalledWith('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error);

        // The same while the next request waits (a cross-origin script error has an empty source
        // and no error object), and after it
        const second = proxySignTransaction('0xbb');
        window.onerror('Script error.', '', 0, 0, null);
        expect(monitor).toHaveBeenCalledTimes(3);
        expect(pageHandler).toHaveBeenCalledTimes(2);
        window[capturedCb]('ok');
        expect(await second).toBe('ok');
        expect(window.onerror).toBe(monitor);
        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error);
        expect(monitor).toHaveBeenCalledTimes(4);
        expect(pageHandler).toHaveBeenCalledTimes(3);
        window.onerror = null;
    });

    test('a monitor that sets itself again, or passes errors on later, gets each page error once', async () => {
        const pageHandler = jest.fn();
        window.onerror = pageHandler;
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });
        const first = proxySignTransaction('0xaa');

        const found = window.onerror;
        const monitor = jest.fn(function (...args) {
            Promise.resolve().then(() => found.apply(this, args));
        });
        window.onerror = monitor;
        window[cbNames[0]]('first');
        expect(await first).toBe('first');

        const second = proxySignTransaction('0xbb');
        window.onerror = monitor; // set again while the next request waits
        const third = proxySignTransaction('0xcc');
        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, new Error('page bug'));
        for (let i = 0; i < 10; i++) await Promise.resolve();
        expect(monitor).toHaveBeenCalledTimes(1);
        expect(pageHandler).toHaveBeenCalledTimes(1);

        window[cbNames[1]]('second');
        window[cbNames[2]]('third');
        expect(await second).toBe('second');
        expect(await third).toBe('third');
        expect(window.onerror).toBe(monitor);
        window.onerror = null;
    });

    test('a handler the page sets for a while and takes off again stays off', async () => {
        const pageHandler = jest.fn();
        window.onerror = pageHandler;
        const cbNames = [];
        window.iTron.sign = jest.fn((data, cbName) => { cbNames.push(cbName); });

        const first = proxySignTransaction('0xaa');
        const saved = window.onerror;
        const temporary = jest.fn();
        window.onerror = temporary;
        const second = proxySignTransaction('0xbb');
        window.onerror = saved;

        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, new Error('page bug'));
        window[cbNames[0]]('first');
        window[cbNames[1]]('second');
        expect(await first).toBe('first');
        expect(await second).toBe('second');
        window.onerror('Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, new Error('page bug'));
        expect(temporary).not.toHaveBeenCalled();
        expect(pageHandler).toHaveBeenCalledTimes(2);
        window.onerror = null;
    });

    test('passes a page error on as it came, and any call when no request waits', async () => {
        const seen = [];
        window.onerror = function (...args) { seen.push([this, ...args]); return 'page'; };
        let capturedCb;
        window.iTron.sign = jest.fn((data, cbName) => { capturedCb = cbName; });
        const request = proxySignTransaction('0xaa');
        const ours = window.onerror;

        // Same this, same values, and the page's answer comes back
        const self = {};
        const error = new Error('page bug');
        expect(ours.call(self, 'Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error)).toBe('page');
        expect(seen).toEqual([[self, 'Uncaught Error: page bug', 'https://dapp/app.js', 1, 2, error]]);

        // A failure from the App is one whatever empty values come with it
        ours('cancle', null, undefined, null, undefined);
        await expect(request).rejects.toBe('cancle');
        expect(seen).toHaveLength(1);
        expect(capturedCb).toBeDefined();

        // Kept by the page after the request: a message alone now goes to the page too
        expect(ours('reported by the page')).toBe('page');
        expect(seen[1].slice(1)).toEqual(['reported by the page']);
        window.onerror = null;
    });

    test('cleans up at once when the bridge call throws', async () => {
        const pageHandler = jest.fn();
        window.onerror = pageHandler;
        let capturedCb;
        window.iTron.sign = jest.fn((data, cbName) => {
            capturedCb = cbName;
            throw new Error('bridge unavailable');
        });

        await expect(proxySignTransaction('0xdata')).rejects.toThrow('bridge unavailable');
        expect(window[capturedCb]).toBeUndefined();
        expect(window.onerror).toBe(pageHandler);

        // The next request works as usual
        window.iTron.sign = jest.fn((data, cbName) => window[cbName]('ok'));
        expect(await proxySignTransaction('0xdata')).toBe('ok');
        expect(window.onerror).toBe(pageHandler);
        window.onerror = null;
    });
});



describe('proxySignTypedData', () => {
    test('constructs EIP712 data and signs', async () => {
        window.iTron.sign = jest.fn((data, cbName) => {
            const parsed = JSON.parse(data);
            expect(parsed.primaryType).toBe('Mail');
            expect(parsed.types).toHaveProperty('EIP712Domain');
            setTimeout(() => window[cbName]('0xtyped_sig'), 5);
        });

        const domain = { name: 'Test', version: '1', chainId: 1 };
        const types = { Mail: [{ name: 'contents', type: 'string' }] };
        const value = { contents: 'Hello' };

        const result = await proxySignTypedData(domain, types, value);
        expect(result).toBe('0xtyped_sig');
    });

    test('EIP712 domain skips null fields', async () => {
        window.iTron.sign = jest.fn((data, cbName) => {
            const parsed = JSON.parse(data);
            expect(parsed.domain).not.toHaveProperty('salt');
            expect(parsed.domain).toHaveProperty('name');
            setTimeout(() => window[cbName]('sig'), 5);
        });

        const domain = { name: 'X', salt: null };
        const types = { Foo: [{ name: 'a', type: 'uint256' }] };
        await proxySignTypedData(domain, types, { a: 1 });
    });

    test('data without a bigint is sent exactly as JSON.stringify writes it', async () => {
        const domain = { name: 'Test', version: '1', chainId: 1 };
        const types = { Mail: [{ name: 'amount', type: 'uint256' }, { name: 'tags', type: 'string[]' }] };
        const value = { amount: '1000000000000000000000', tags: ['a', 'b'], extra: 1.5 };

        await proxySignTypedData(domain, types, value);
        expect(window.iTron.sign.mock.calls[0][0]).toBe(JSON.stringify({
            types: { ...types, EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }] },
            domain,
            primaryType: 'Mail',
            message: value,
        }));
    });

    test('data that cannot be sent rejects instead of throwing', async () => {
        const circular = {};
        circular.self = circular;
        const types = { Mail: [{ name: 'self', type: 'string' }] };

        let promise;
        expect(() => { promise = proxySignTypedData({ name: 'Test' }, types, circular); }).not.toThrow();
        await expect(promise).rejects.toThrow();
        expect(window.iTron.sign).not.toHaveBeenCalled();
    });
});

describe('applySignProxy', () => {
    test('replaces all signing methods on trx object', () => {
        const trx = {
            sign: null, signTransaction: null,
            multiSign: null, signMessageV2: null,
            _signTypedData: null,
        };

        applySignProxy(trx);

        expect(trx.sign).toBe(proxySignTransaction);
        expect(trx.signTransaction).toBe(proxySignTransaction);
        expect(trx.multiSign).toBe(proxySignTransaction);
        expect(typeof trx.signMessageV2).toBe('function');
        expect(trx._signTypedData).toBe(proxySignTypedData);
    });

    test('signMessageV2 takes a callback, and ignores a private key or options', async () => {
        const trx = {};
        applySignProxy(trx);
        const cb = jest.fn();

        await expect(trx.signMessageV2('hello', cb)).resolves.toBe('signed_hello');
        await expect(trx.signMessageV2('hello', 'private key', cb)).resolves.toBe('signed_hello');
        expect(cb.mock.calls).toEqual([[null, 'signed_hello'], [null, 'signed_hello']]);
        await expect(trx.signMessageV2('hello', 'private key')).resolves.toBe('signed_hello');
        expect(window.iTron.signMessageV2.mock.calls.map((c) => c[2])).toEqual(['1', '1', '1']);
    });
});
