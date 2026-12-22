import { ExtendedError, Logger, UnreachableStatementError } from "@ts-core/common";
import { TransportSocketRoomCommand, ITransportSocketRoomDto, TransportSocketUserId, TransportSocketRoomAction } from "@ts-core/socket-common";
import { TransportSocketCommandAsyncHandler } from "../TransportSocketCommandAsyncHandler";
import { TransportSocket } from "../TransportSocket";
import { ISocketUser } from "../../SocketServer";
import * as _ from 'lodash';

export class TransportSocketRoomHandler extends TransportSocketCommandAsyncHandler<ITransportSocketRoomDto, string, TransportSocketRoomCommand> {
    // --------------------------------------------------------------------------
    //
    //  Constructor
    //
    // --------------------------------------------------------------------------

    constructor(logger: Logger, transport: TransportSocket) {
        super(logger, transport, TransportSocketRoomCommand.NAME);
    }

    // --------------------------------------------------------------------------
    //
    //  Protected Methods
    //
    // --------------------------------------------------------------------------

    protected async check(name: string, user: ISocketUser<TransportSocketUserId>, action: TransportSocketRoomAction): Promise<void> {
        if (this.transport.socket.isUserRoom(name)) {
            throw new ExtendedError(`Forbidden "${name}" room`);
        }
    }

    // --------------------------------------------------------------------------
    //
    //  Public Methods
    //
    // --------------------------------------------------------------------------

    public async execute(params: ITransportSocketRoomDto, user: ISocketUser<TransportSocketUserId>): Promise<string> {
        let { clientId } = user;
        let { name, action } = params;
        let rooms = _.castArray(name);

        if (_.isEmpty(rooms) || !_.every(rooms, room => typeof room === 'string')) {
            throw new ExtendedError('Invalid room name');
        }

        for (let room of rooms) {
            await this.check(room, user, action);
        }

        switch (action) {
            case TransportSocketRoomAction.ADD:
                return this.transport.socket.addClientToRoom(clientId, name);
            case TransportSocketRoomAction.REMOVE:
                for (let room of rooms) {
                    await this.transport.socket.removeClientFromRoom(clientId, room);
                }
                return rooms[0];
            default:
                throw new UnreachableStatementError(action);
        }
    }
}
