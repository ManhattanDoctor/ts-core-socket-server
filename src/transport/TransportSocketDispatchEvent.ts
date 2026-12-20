import { ITransportEvent, TransportEvent } from '@ts-core/common';
import { ITransportSocketEventOptions } from '@ts-core/socket-common';

export class TransportSocketDispatchEvent<T = unknown> extends TransportEvent<ITransportSocketDispatch<T>> {
    // --------------------------------------------------------------------------
    //
    //  Public Static Properties
    //
    // --------------------------------------------------------------------------

    public static readonly NAME = 'TransportSocketDispatchEvent';

    // --------------------------------------------------------------------------
    //
    //  Constructor
    //
    // --------------------------------------------------------------------------

    public constructor(data: ITransportSocketDispatch<T>) {
        super(TransportSocketDispatchEvent.NAME, data);
    }
}

export interface ITransportSocketDispatch<T> {
    namespace: string;
    event: ITransportEvent<T>;
    options: ITransportSocketEventOptions;
}
