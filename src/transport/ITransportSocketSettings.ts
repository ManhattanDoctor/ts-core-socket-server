import { ITransport, ITransportSettings } from '@ts-core/common';

export interface ITransportSocketSettings<T extends ITransport = ITransport> extends ITransportSettings {
    /** Each server, including the publisher, must receive its own copy of every event. */
    transport?: T;
}
