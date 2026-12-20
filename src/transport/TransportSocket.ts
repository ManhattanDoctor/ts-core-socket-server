import * as _ from 'lodash';
import { ExtendedError, ILogger, ITransportCommand, ITransportCommandAsync, ITransportEvent, ITransport } from '@ts-core/common';
import { takeUntil } from 'rxjs';
import { TransportSocketImpl, ITransportSocketCommandOptions, TRANSPORT_SOCKET_COMMAND_RESPONSE_METHOD, TRANSPORT_SOCKET_COMMAND_REQUEST_METHOD, ITransportSocketEventOptions, ITransportSocketCommandRequest, TRANSPORT_SOCKET_EVENT, ITransportSocketRequestPayload } from '@ts-core/socket-common';
import { ITransportSocketSettings } from './ITransportSocketSettings';
import { ITransportSocketDispatch, TransportSocketDispatchEvent } from './TransportSocketDispatchEvent';
import { TransportSocketServer } from './TransportSocketServer';

export class TransportSocket<S extends TransportSocketServer = TransportSocketServer, T extends ITransport = ITransport> extends TransportSocketImpl<ITransportSocketSettings<T>> {
    // --------------------------------------------------------------------------
    //
    //  Properties
    //
    // --------------------------------------------------------------------------

    protected _socket: S;

    // --------------------------------------------------------------------------
    //
    //  Constructor
    //
    // --------------------------------------------------------------------------

    constructor(logger: ILogger, settings: ITransportSocketSettings<T>, socket: S) {
        super(logger, settings);

        this._socket = socket;
        this.socket.evented.pipe(takeUntil(this.destroyed)).subscribe(this.requestEventReceived);
        this.socket.requested.pipe(takeUntil(this.destroyed)).subscribe(this.responseRequestReceived);
        this.socket.responsed.pipe(takeUntil(this.destroyed)).subscribe(this.requestResponseReceived);

        if (!_.isNil(settings?.transport)) {
            settings.transport.getDispatcher<TransportSocketDispatchEvent>(TransportSocketDispatchEvent.NAME)
                .pipe(takeUntil(this.destroyed))
                .subscribe(this.eventDispatchHandler);
        }
    }

    // --------------------------------------------------------------------------
    //
    //  Protected Methods
    //
    // --------------------------------------------------------------------------

    protected createCommand<U>(item: ITransportSocketRequestPayload<U>): ITransportCommand<U> {
        let command = super.createCommand(item);
        command['userId'] = item.options.userId;
        command['clientId'] = item.options.clientId;
        return command;
    }

    protected createEvent<U>(item: any): ITransportEvent<U> {
        let event = super.createEvent<U>(item);
        event['userId'] = item.userId;
        event['clientId'] = item.clientId;
        return event;
    }

    protected async eventRequestExecute<U>(event: ITransportEvent<U>, options: ITransportSocketEventOptions): Promise<void> {
        let transport = this.settings?.transport;
        if (_.isNil(transport)) {
            return this.eventDispatchLocal(event, options);
        }

        if (!this.isEventTargetValid(options)) {
            throw new ExtendedError('Invalid socket event target');
        }

        // Match the JSON seen by Socket.IO clients, including nested dates in DTOs.
        let { uid, name, data, traceId } = event;
        let { userId, clientId, room, isOnlyOne } = options;
        let item: ITransportSocketDispatch<U> = {
            namespace: this.socket.namespace.name,
            event: { uid, name, data, traceId },
            options: { userId, clientId, room, isOnlyOne }
        };
        transport.dispatch(new TransportSocketDispatchEvent<U>(JSON.parse(JSON.stringify(item))));
    }

    protected async eventDispatchLocal<U>(event: ITransportEvent<U>, options: ITransportSocketEventOptions): Promise<void> {
        let method = TRANSPORT_SOCKET_EVENT;
        if (!_.isNil(options.userId)) {
            await this.socket.emitToUser(method, event, options.userId, options.isOnlyOne);
        }
        else if (!_.isNil(options.clientId)) {
            await this.socket.emitToClient(method, event, options.clientId);
        }
        else if (!_.isNil(options.room)) {
            await this.socket.emitToRoom(method, event, options.room);
        }
        else {
            await this.socket.emit(method, event);
        }
    }

    protected isEventTargetValid(options: ITransportSocketEventOptions): boolean {
        if (!_.isPlainObject(options)) return false;
        let { userId, clientId, room } = options;
        if (!_.isUndefined(userId)) return _.isFinite(userId) || (_.isString(userId) && !_.isEmpty(userId));
        if (!_.isUndefined(clientId)) return _.isString(clientId) && !_.isEmpty(clientId);
        if (!_.isUndefined(room)) {
            let rooms = _.castArray(room);
            return !_.isEmpty(rooms) && _.every(rooms, item => _.isString(item) && !_.isEmpty(item));
        }
        // Only an explicit empty target may broadcast to the entire namespace.
        return _.every(_.keys(options), key => _.isUndefined(options[key]));
    }

    protected async commandRequestExecute<U>(command: ITransportCommand<U>, options: ITransportSocketCommandOptions, isNeedReply: boolean): Promise<void> {
        let method = TRANSPORT_SOCKET_COMMAND_REQUEST_METHOD;
        let payload = this.createRequestPayload(command, options, isNeedReply);
        try {
            if (!_.isNil(options.userId)) {
                await this.socket.emitToUser(method, payload, options.userId, options.isOnlyOne);
            }
            else if (!_.isNil(options.clientId)) {
                await this.socket.emitToClient(method, payload, options.clientId);
            }
            else if (!_.isNil(options.room)) {
                await this.socket.emitToRoom(method, payload, options.room);
            }
            else {
                await this.socket.emit(method, payload);
            }
        }
        catch (error) {
            this.commandRequestErrorCatch(command, options, isNeedReply, error);
        }
    }

    protected async commandResponseExecute<U, V>(command: ITransportCommandAsync<U, V>, request: ITransportSocketCommandRequest): Promise<void> {
        let payload = this.createResponsePayload(command, request);
        try {
            if (!_.isNil(request.clientId)) {
                await this.socket.emitToClient(TRANSPORT_SOCKET_COMMAND_RESPONSE_METHOD, payload, request.clientId);
            }
            else {
                throw new ExtendedError(`Command request "clientId" must be not nil`);
            }
        }
        catch (error) {
            this.commandResponseErrorCatch(command, request, error);
        }
    }

    protected async commandResponseDispatch<U>(command: ITransportCommand<U>, options: ITransportSocketCommandOptions, isNeedReply: boolean): Promise<void> {
        command['userId'] = options.userId;
        command['clientId'] = options.clientId;
        return super.commandResponseRequestDispatch(command, options, isNeedReply);
    }

    // --------------------------------------------------------------------------
    //
    //  Event Handlers
    //
    // --------------------------------------------------------------------------

    protected eventDispatchHandler = async (item: TransportSocketDispatchEvent): Promise<void> => {
        if (_.isNil(this.socket?.namespace) || item.data?.namespace !== this.socket.namespace.name) {
            return;
        }
        let { event, options } = item.data;
        if (!_.isString(event?.name) || !_.isString(event.uid) || !this.isEventTargetValid(options)) {
            this.warn('Invalid socket dispatch event');
            return;
        }
        try {
            await this.eventDispatchLocal(event, options);
        }
        catch (error) {
            this.eventRequestErrorCatch(event, options, error);
        }
    };

    // --------------------------------------------------------------------------
    //
    //  Public Methods
    //
    // --------------------------------------------------------------------------

    public destroy(): void {
        if (this.isDestroyed) {
            return;
        }
        super.destroy();
        this._socket = null;
    }

    // --------------------------------------------------------------------------
    //
    //  Public Properties
    //
    // --------------------------------------------------------------------------

    public get socket(): S {
        return this._socket;
    }
}
