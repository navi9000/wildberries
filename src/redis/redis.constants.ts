const prefix = 'wildberries';

const getKey = (key: string) => `${prefix}:${key}`;

export const getListingsKey = () => getKey('listings:sku-to-chrt-id');

export const getStocksUpdateStatusKey = () => getKey('stocks:update:status');
