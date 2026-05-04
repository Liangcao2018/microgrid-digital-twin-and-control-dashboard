import type { Server as SocketIOServer } from 'socket.io';
import type {
  BessControlPayload,
  ControllerParams,
  ControllerState,
  DeviceTogglePayload,
  LoadUpdatePayload,
  WeatherUpdatePayload,
} from 'shared';

import { SimulationService } from './simulation';

export function setupWebSocket(io: SocketIOServer, simulationService: SimulationService): void {
  simulationService.onSnapshot((snapshot) => {
    io.emit('simulation:state', snapshot);
  });

  simulationService.onHistory((points) => {
    io.emit('data:history', points);
  });

  simulationService.onAlert((alert) => {
    io.emit('simulation:alert', alert);
  });

  io.on('connection', async (socket) => {
    socket.emit('simulation:state', simulationService.getSnapshot());
    const history = await simulationService.getHistory(120);
    socket.emit('data:history', history.points);

    socket.on('simulation:start', () => {
      void simulationService.start();
    });

    socket.on('simulation:stop', () => {
      void simulationService.stop();
    });

    socket.on('simulation:reset', () => {
      void simulationService.reset();
    });

    socket.on('control:setWeather', (payload: WeatherUpdatePayload) => {
      void simulationService.setWeather(payload);
    });

    socket.on('control:setBessMode', (payload: BessControlPayload) => {
      void simulationService.setBessControl(payload);
    });

    socket.on('control:toggleDevice', (payload: DeviceTogglePayload) => {
      void simulationService.toggleDevice(payload);
    });

    socket.on('control:setLoad', (payload: LoadUpdatePayload) => {
      void simulationService.setLoad(payload);
    });

    socket.on('control:setController', (payload: Partial<ControllerState> & { params?: Partial<ControllerParams> }) => {
      void simulationService.setController(payload);
    });
  });
}
