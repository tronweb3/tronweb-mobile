// Loads src/index.js against the real tronweb dist (not the mock) to catch integration gaps.
const path = require('path');

const realTronWeb = path.resolve(__dirname, '../node_modules/tronweb/dist/TronWeb.js');

beforeEach(() => {
    window.iTron = { requestAddress: jest.fn() };
});

afterEach(() => {
    delete window.iTron;
    delete window.tronWeb;
});

test('page load with real TronWeb exposes tronWeb but does not connect', () => {
    window.iTron.isHostAuthorized = jest.fn(() => '');
    jest.isolateModules(() => {
        jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
        require('../src/index');
    });
    expect(window.tronWeb.constructor.version).toBe(require(realTronWeb).TronWeb.version);
    expect(window.iTron.requestAddress).not.toHaveBeenCalled();
    expect(window.tronWeb.ready).toBe(false);
    expect(window.tronWeb.defaultAddress.base58).toBeFalsy();
    expect(window.tronLink.tronWeb).toBeUndefined();
    expect(window.tron.isConnected()).toBe(false);
});

test('page load on an authorized host connects without asking the App', () => {
    // A valid base58 address built by the real tronweb, as the App would return it
    const address = require(realTronWeb).TronWeb.address.fromHex('41' + '11'.repeat(20));
    window.iTron.isHostAuthorized = jest.fn(() => address);
    jest.isolateModules(() => {
        jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
        require('../src/index');
    });
    expect(window.iTron.isHostAuthorized).toHaveBeenCalledWith(); // no argument
    expect(window.iTron.requestAddress).not.toHaveBeenCalled();
    expect(window.tronWeb.ready).toBe(true);
    expect(window.tron.tronWeb.defaultAddress.base58).toBe(address);
    expect(window.tronLink.tronWeb.defaultAddress.base58).toBe(address);
    expect(window.tronLink.ready).toBe(true);
    expect(window.tron.isConnected()).toBe(true);
});

test('the TIP-6963 announcement at load already carries the restored connection', () => {
    const address = require(realTronWeb).TronWeb.address.fromHex('41' + '11'.repeat(20));
    window.iTron.isHostAuthorized = jest.fn(() => address);
    // A DApp listening before the library loads reads the provider as soon as it is announced
    let seen = null;
    const onAnnounce = (e) => {
        const { provider } = e.detail;
        seen = { ready: provider.ready, address: provider.tronWeb && provider.tronWeb.defaultAddress.base58 };
    };
    window.addEventListener('TIP6963:announceProvider', onAnnounce);
    try {
        jest.isolateModules(() => {
            jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
            require('../src/index');
        });
    } finally {
        window.removeEventListener('TIP6963:announceProvider', onAnnounce);
    }
    expect(seen).toEqual({ ready: true, address });
});

test.each([[''], ['null'], ['undefined'], ['false']])(
    'page load stays unconnected when the App returns %p',
    (value) => {
        window.iTron.isHostAuthorized = jest.fn(() => value);
        jest.isolateModules(() => {
            jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
            require('../src/index');
        });
        expect(window.tronWeb.ready).toBe(false);
        expect(window.tronLink.tronWeb).toBeUndefined();
        expect(window.tron.isConnected()).toBe(false);
    },
);

test('page load still exposes tronWeb on MainNet when reading the native environment throws', () => {
    window.iTron.isTest = jest.fn(() => { throw new Error('bridge error'); });
    window.iTron.getCurrentNet = jest.fn(() => { throw new Error('bridge error'); });
    jest.isolateModules(() => {
        jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
        require('../src/index');
    });
    expect(window.tronWeb.fullNode.host).toBe('https://api.trongrid.io');
    expect(window.tron.isConnected()).toBe(false);
});

describe('typed data holding a bigint', () => {
    const real = require(realTronWeb);
    const encoder = real.utils._TypedDataEncoder;
    const contract = real.TronWeb.address.fromHex('41' + '22'.repeat(20));
    const domain = { name: 'Test', version: '1', chainId: 728126428, verifyingContract: contract };

    // Loads the library with an App that answers every signing request with 'signature'
    function load() {
        window.iTron.sign = jest.fn((data, cbName) => window[cbName]('signature'));
        jest.isolateModules(() => {
            jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
            require('../src/index');
        });
    }

    // What the App received, as the typed data it would hash
    function sent() {
        const { domain: sentDomain, types, message } = JSON.parse(window.iTron.sign.mock.calls[0][0]);
        delete types.EIP712Domain;
        return { domain: sentDomain, types, message };
    }

    test.each([
        ['uint256', 2n ** 255n, '57896044618658097711785492504343953926634992332820282019728792003956564819968'],
        ['int256', -(2n ** 200n), '-1606938044258990275541962092341162602522202993782792835301376'],
        ['uint8', 5n, '5'],
        ['trcToken', 1002000n, '1002000'],
        ['uint256[]', [1n, 2n ** 100n, 3], ['1', '1267650600228229401496703205376', 3]],
    ])('%s is sent as a decimal string that hashes the same', async (type, value, expected) => {
        load();
        const types = { Mail: [{ name: 'x', type }] };
        await expect(window.tronWeb.trx.signTypedData(domain, types, { x: value })).resolves.toBe('signature');
        expect(sent().message).toEqual({ x: expected });
        expect(encoder.hash(sent().domain, sent().types, sent().message)).toBe(encoder.hash(domain, types, { x: value }));
    });

    test('a bigint in the domain and in nested data is converted too', async () => {
        load();
        const types = {
            Order: [{ name: 'maker', type: 'address' }, { name: 'items', type: 'Item[]' }],
            Item: [{ name: 'amount', type: 'uint256' }, { name: 'memo', type: 'string' }],
        };
        const value = { maker: contract, items: [{ amount: 7n, memo: 'a' }, { amount: 8n, memo: 'b' }] };
        const bigDomain = { ...domain, chainId: 728126428n };
        await window.tron.request({ method: 'eth_signTypedData', params: { domain: bigDomain, types, message: value } });
        expect(sent().domain.chainId).toBe('728126428');
        expect(sent().message.items).toEqual([{ amount: '7', memo: 'a' }, { amount: '8', memo: 'b' }]);
        expect(encoder.hash(sent().domain, sent().types, sent().message)).toBe(encoder.hash(bigDomain, types, value));
    });

    test.each([
        ['bool', 0n],     // '0' would be signed as true
        ['bool', 1n],     // the App cannot read '1' as a bool
        ['bool[]', [true, 1n]],
        ['string', 123n], // not valid typed data to begin with
    ])('a bigint as %s is rejected and never reaches the App', async (type, value) => {
        load();
        const types = { Mail: [{ name: 'x', type }] };
        await expect(window.tronWeb.trx.signTypedData(domain, types, { x: value })).rejects.toThrow();
        expect(window.iTron.sign).not.toHaveBeenCalled();
    });

    test('a bigint as a bool in a nested struct is rejected', async () => {
        load();
        const types = { Order: [{ name: 'item', type: 'Item' }], Item: [{ name: 'ok', type: 'bool' }] };
        await expect(window.tronWeb.trx.signTypedData(domain, types, { item: { ok: 1n } })).rejects.toThrow('BigInt');
        expect(window.iTron.sign).not.toHaveBeenCalled();
    });

    test('a real bool next to a bigint is still sent as a bool', async () => {
        load();
        const types = { Mail: [{ name: 'ok', type: 'bool' }, { name: 'n', type: 'uint256' }] };
        await expect(window.tronWeb.trx.signTypedData(domain, types, { ok: true, n: 1n })).resolves.toBe('signature');
        expect(sent().message).toEqual({ ok: true, n: '1' });
    });
});
