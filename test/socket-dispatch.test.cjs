require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Server } = require('socket.io');
const { io } = require('socket.io-client');
const { TransportEvent, TransportLocal, TransportCommand } = require('@ts-core/common');
const { TRANSPORT_SOCKET_CONNECTED, TRANSPORT_SOCKET_EVENT, TRANSPORT_SOCKET_COMMAND_REQUEST_METHOD } = require('@ts-core/socket-common');
const { TransportSocket, TransportSocketServer, TransportSocketDispatchEvent } = require('../dist/cjs/public-api');

const logger = { log() {}, debug() {}, verbose() {}, error() {}, warn() {} };

class Gateway extends TransportSocketServer {
    async getClientUserId(client) {
        return client.handshake.auth.id;
    }
}

async function server(t, transport, namespace = '/test') {
    const http = createServer();
    const server = new Server(http, { transports: ['websocket'] });
    const room = server.of(namespace);
    const gateway = new Gateway(logger);
    const socket = new TransportSocket(logger, { transport }, gateway);
    gateway.afterInit(room);
    room.on('connection', client => gateway.handleConnection(client));
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const clients = [];
    t.after(async () => {
        for (const client of clients) client.disconnect();
        socket.destroy();
        gateway.destroy();
        await server.close();
    });
    async function connect(id) {
        const client = io('http://127.0.0.1:' + http.address().port + namespace, {
            auth: { id }, transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false
        });
        clients.push(client);
        client.received = [];
        client.on(TRANSPORT_SOCKET_EVENT, event => client.received.push(event));
        const ready = once(client, TRANSPORT_SOCKET_CONNECTED);
        client.connect();
        await ready;
        return client;
    }
    async function flush() {
        await new Promise(resolve => setImmediate(resolve));
        const ready = clients.filter(client => client.connected).map(client => once(client, 'barrier'));
        room.emit('barrier');
        await Promise.all(ready);
    }
    return { socket, gateway, connect, flush };
}

test('direct dispatch remains local without a transport', { timeout: 5000 }, async t => {
    const a = await server(t);
    const b = await server(t);
    const one = await a.connect(7);
    const two = await b.connect(7);
    a.socket.dispatch(new TransportEvent('direct'), { userId: 7 });
    await Promise.all([a.flush(), b.flush()]);
    assert.deepEqual(one.received.map(item => item.name), ['direct']);
    assert.deepEqual(two.received, []);
});

test('one shared bus routes events without echo, duplicate room delivery or namespace leaks', { timeout: 8000 }, async t => {
    const bus = new TransportLocal(logger, { isStrict: true });
    t.after(() => bus.destroy());
    const published = [];
    bus.getDispatcher(TransportSocketDispatchEvent.NAME).subscribe(item => published.push(item.data));
    const a = await server(t, bus);
    const b = await server(t, bus);
    const other = await server(t, bus, '/other');
    const clients = [await a.connect(7), await b.connect(7), await b.connect(7), await b.connect(8), await other.connect(7)];
    await a.gateway.addClientToRoom(clients[0].id, 'red');
    await b.gateway.addClientToRoom(clients[1].id, ['red', 'blue']);
    await b.gateway.addClientToRoom(clients[3].id, 'blue');
    const flush = () => Promise.all([a.flush(), b.flush(), other.flush()]);
    async function send(node, options, expected) {
        const event = new TransportEvent('progress', { date: new Date(0), percent: 42 });
        const count = published.length;
        node.socket.dispatch(event, options);
        await flush();
        assert.equal(published.length, count + 1);
        assert.equal(published[count].event.data.date, new Date(0).toISOString());
        assert.deepEqual(clients.map(client => client.received.filter(item => item.uid === event.uid).length), expected);
    }
    await send(a, { room: 'red' }, [1, 1, 0, 0, 0]);
    await send(b, { room: ['red', 'blue'] }, [1, 1, 0, 1, 0]);
    await send(a, { userId: 7 }, [1, 1, 1, 0, 0]);
    await send(b, { clientId: clients[0].id }, [1, 0, 0, 0, 0]);
    await send(a, { userId: 7, isOnlyOne: true }, [1, 1, 0, 0, 0]);
    await send(b, undefined, [1, 1, 1, 1, 0]);
    await send(a, { room: 'empty' }, [0, 0, 0, 0, 0]);
    const counts = clients.map(client => client.received.length);
    for (const options of [{ room: [] }, { userId: null }, { unknown: 7 }, null]) {
        bus.dispatch(new TransportSocketDispatchEvent({
            namespace: '/test', event: { name: 'invalid', uid: 'x' }, options
        }));
    }
    await flush();
    assert.deepEqual(clients.map(client => client.received.length), counts);
    a.socket.destroy();
    await send(b, { room: 'red' }, [0, 1, 0, 0, 0]);
});

test('a configured transport is the only delivery path', { timeout: 5000 }, async t => {
    const bus = new TransportLocal(logger);
    t.after(() => bus.destroy());
    const publish = bus.dispatch.bind(bus);
    let envelope;
    bus.dispatch = event => { envelope = JSON.parse(JSON.stringify(event)); };
    const a = await server(t, bus);
    const client = await a.connect(4);
    a.socket.dispatch(new TransportEvent('delayed'), { userId: 4 });
    await a.flush();
    assert.deepEqual(client.received, []);
    publish(envelope);
    await a.flush();
    assert.deepEqual(client.received.map(event => event.name), ['delayed']);
});

test('client events stay local and socket commands bypass the bus', { timeout: 5000 }, async t => {
    const bus = new TransportLocal(logger);
    t.after(() => bus.destroy());
    const published = [];
    bus.getDispatcher(TransportSocketDispatchEvent.NAME).subscribe(item => published.push(item));
    const a = await server(t, bus);
    const client = await a.connect(7);
    const local = new Promise(resolve => a.socket.getDispatcher('incoming').subscribe(resolve));
    client.emit(TRANSPORT_SOCKET_EVENT, new TransportEvent('incoming', { value: 1 }));
    assert.equal((await local).userId, 7);
    const command = once(client, TRANSPORT_SOCKET_COMMAND_REQUEST_METHOD);
    a.socket.send(new TransportCommand('local-command', { value: 2 }), { clientId: client.id });
    assert.equal((await command)[0].name, 'local-command');
    await a.flush();
    assert.deepEqual(published, []);
});

test('a reconnected user receives events on the new server', { timeout: 5000 }, async t => {
    const bus = new TransportLocal(logger);
    t.after(() => bus.destroy());
    const a = await server(t, bus);
    const b = await server(t, bus);
    const client = await a.connect(7);
    const disconnected = once(a.gateway.getClient(client.id), 'disconnect');
    client.disconnect();
    await disconnected;
    const next = await b.connect(7);
    a.socket.dispatch(new TransportEvent('after-reconnect'), { userId: 7 });
    await b.flush();
    assert.deepEqual(next.received.map(event => event.name), ['after-reconnect']);
    assert.deepEqual(client.received, []);
});

test('RabbitMQ delivers to both servers and restores event subscriptions on explicit reconnect', {
    skip: !process.env.AMQP_TEST_PORT, timeout: 15000
}, async t => {
    const { TransportAmqp } = require('@ts-core/backend');
    const prefix = 'socket-test.' + process.pid + '.' + Date.now();
    async function connectBus() {
        const bus = new TransportAmqp(logger, {
            amqpProtocol: 'amqp', amqpHost: '127.0.0.1', amqpPort: Number(process.env.AMQP_TEST_PORT),
            amqpUserName: 'guest', amqpPassword: 'guest', amqpVhost: '/', amqpQueuePrefix: prefix,
            isExitApplicationOnDisconnect: false, reconnectMaxAttempts: 1
        });
        t.after(() => bus.destroy());
        await bus.connect();
        return bus;
    }
    const first = await connectBus();
    const second = await connectBus();
    const a = await server(t, first);
    const b = await server(t, second);
    const owner = [await a.connect(7), await b.connect(7)];
    const other = await b.connect(8);
    await a.gateway.addClientToRoom(owner[0].id, 'task');
    await b.gateway.addClientToRoom(owner[1].id, 'task');
    async function send(node, options) {
        const event = new TransportEvent('progress', { percent: 42 });
        const ready = owner.map(client => once(client, TRANSPORT_SOCKET_EVENT));
        node.socket.dispatch(event, options);
        const received = await Promise.all(ready);
        for (const [item] of received) assert.equal(item.uid, event.uid);
    }
    await send(a, { room: ['task', 'user7'] });
    second.disconnect();
    await second.connect();
    await send(b, { userId: 7 });
    await send(a, { room: 'task' });
    await Promise.all([a.flush(), b.flush()]);
    assert.deepEqual(owner.map(client => client.received.length), [3, 3]);
    assert.deepEqual(other.received, []);
});
