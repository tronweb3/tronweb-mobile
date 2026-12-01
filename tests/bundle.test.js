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
    expect(window.iTron.isHostAuthorized).toHaveBeenCalledWith(window.location.hostname);
    expect(window.iTron.requestAddress).not.toHaveBeenCalled();
    expect(window.tronWeb.ready).toBe(true);
    expect(window.tron.tronWeb.defaultAddress.base58).toBe(address);
    expect(window.tronLink.tronWeb.defaultAddress.base58).toBe(address);
    expect(window.tronLink.ready).toBe(true);
    expect(window.tron.isConnected()).toBe(true);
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
