// Page load in older Apps, which have no iTron.isHostAuthorized
const path = require('path');

const realTronWeb = path.resolve(__dirname, '../node_modules/tronweb/dist/TronWeb.js');
const ADDRESS = require(realTronWeb).TronWeb.address.fromHex('41' + '11'.repeat(20));

function load() {
    jest.isolateModules(() => {
        jest.doMock('tronweb/dist/TronWeb.js', () => jest.requireActual(realTronWeb));
        require('../src/index');
    });
}

beforeEach(() => {
    window.iTron = { getCurrentAccount: jest.fn(() => ADDRESS), requestAddress: jest.fn() };
});

afterEach(() => {
    delete window.iTron;
    delete window.tronWeb;
});

test('an older App is connected at load, and a DApp request shares its answer', async () => {
    load();
    expect(window.tronWeb.defaultAddress.base58).toBe(ADDRESS);
    expect(window.tronLink.ready).toBe(true);
    expect(window.iTron.requestAddress).toHaveBeenCalledTimes(1);
    const request = window.tron.request({ method: 'eth_requestAccounts' });
    window[window.iTron.requestAddress.mock.calls[0][0]](ADDRESS);
    await expect(request).resolves.toEqual([ADDRESS]);
});

test('a rejected prompt is ignored', async () => {
    window.iTron.getCurrentAccount = () => '';
    window.iTron.requestAddress = jest.fn((cbName) => window[cbName](''));
    load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.tron.isConnected()).toBe(false);
});

test.each([
    ['returns nothing', () => ''],
    ['throws', () => { throw new Error('bridge error'); }],
])('an App whose isHostAuthorized %s is not connected the old way', (_, isHostAuthorized) => {
    window.iTron.isHostAuthorized = isHostAuthorized;
    load();
    expect(window.iTron.getCurrentAccount).not.toHaveBeenCalled();
    expect(window.iTron.requestAddress).not.toHaveBeenCalled();
    expect(window.tron.isConnected()).toBe(false);
});
