function aesCargoAmount(value) {
  let text = String(value ?? '').trim();
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replace(/\./g, '') : text.replace(/,/g, '');
  }
  const amount = Number(text.replace(',', '.'));
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function aesGrossFromSacks(sackKg, tareKg, packages) {
  const weight = aesCargoAmount(sackKg);
  const tare = aesCargoAmount(tareKg);
  const count = aesCargoAmount(packages);
  return weight > 0 && tare != null && count > 0 ? (weight + tare) * count : null;
}

function aesRemittanceCargo(load, allocatedKg) {
  const bagWeight = aesCargoAmount(load.bagWeight);
  const bagTare = aesCargoAmount(load.bagTare);
  const fullNet = aesCargoAmount(load.remessa?.xml?.weightKg ?? load.weight ?? load.totalKg);
  const net = allocatedKg ?? fullNet;
  const wholeLoad = allocatedKg == null || (fullNet != null && Math.abs(fullNet - allocatedKg) < 0.0005);
  const fullBags = aesCargoAmount(load.bagTotal ?? load.bags);
  const impliedBags = net > 0 && bagWeight > 0 ? net / bagWeight : 0;
  const rounded = Math.round(impliedBags);
  const bags = wholeLoad && fullBags > 0 ? fullBags
    : rounded > 0 && Math.abs(impliedBags - rounded) < 0.00001 ? rounded : null;
  const savedGross = aesCargoAmount(load.grossWeight);
  const gross = aesGrossFromSacks(bagWeight, bagTare, bags)
    ?? (wholeLoad && savedGross > 0 && savedGross >= net ? savedGross : null);
  return { net, bags, gross, bagWeight, bagTare };
}

function aesSumCargo(rows, key) {
  const amounts = rows.map(row => aesCargoAmount(row[key]));
  return amounts.length && amounts.every(amount => amount != null)
    ? amounts.reduce((total, amount) => total + amount, 0) : null;
}

function aesUniformPacking(rows) {
  const first = rows[0];
  return first?.bagWeight > 0 && first.bagTare != null &&
    rows.every(row => row.bagWeight === first.bagWeight && row.bagTare === first.bagTare) ? first : null;
}

async function aesReadDocumentAllocations(order) {
  const client = window.aesSharedClient;
  if (!client) return [];
  const rows = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const {data, error} = await client.from('aes_export_invoice_allocations')
      .select('invoice_id,truck_id,quantity_kg,invoice:aes_export_invoices!inner(order_number,container_numbers),truck:aes_loading_trucks(payload)')
      .eq('invoice.order_number', order).order('invoice_id').order('truck_id')
      .range(offset, offset + pageSize - 1);
    if (error) throw Error('Não foi possível consultar os pesos da Nota de exportação.');
    rows.push(...data.map(item => ({
      ...aesRemittanceCargo(item.truck?.payload || {}, aesCargoAmount(item.quantity_kg)),
      containerNumbers: item.invoice?.container_numbers || []
    })));
    if (data.length < pageSize) return rows;
  }
}

async function aesLoadBrokerDocumentCargo(order) {
  const client = window.aesSharedClient;
  const [registered, allocations, truckResult] = await Promise.all([
    loadBrokerRegisteredContainers(order.order),
    aesReadDocumentAllocations(order.order),
    client?.from('aes_loading_trucks').select('payload').eq('order_number',order.order).is('removed_at',null)
  ]);
  const trucks = truckResult?.data ? truckResult.data.map(row => row.payload || {}) : order.trucks || [];
  const truckCargo = trucks.map(truck => aesRemittanceCargo(truck));
  const packing = aesUniformPacking(allocations.length ? allocations : truckCargo);
  const containers = (registered.length ? registered : order.containers || [])
    .filter(container => container.number || container.container)
    .map(container => {
      const number = container.number || container.container;
      const exact = allocations.filter(row => row.containerNumbers.length === 1 && row.containerNumbers[0] === number);
      const relevant = allocations.filter(row => row.containerNumbers.includes(number));
      const profile = relevant.length ? aesUniformPacking(relevant) : packing;
      const net = container.netWeightKg ?? container.netWeight ?? container.net;
      const bags = aesSumCargo(exact, 'bags') ?? container.bagCount ?? container.items ?? container.bags;
      const gross = aesSumCargo(exact, 'gross')
        ?? aesGrossFromSacks(container.bagWeight ?? profile?.bagWeight ?? (net > 0 && bags > 0 ? net / bags : null),
          container.bagTare ?? profile?.bagTare, bags)
        ?? container.grossWeightKg ?? container.grossWeight ?? container.gross;
      const grossKg = aesCargoAmount(gross);
      return {...container, number, netWeightKg:net, bagCount:bags,
        grossWeightKg:grossKg == null ? null : Number(grossKg.toFixed(3))};
    });
  const allocatedNumbers = new Set(allocations.flatMap(row => row.containerNumbers));
  const assignedContainers = containers.filter(container => allocatedNumbers.has(container.number));
  const registeredGross = allocations.every(row => row.containerNumbers.length) && assignedContainers.length === allocatedNumbers.size
    ? aesSumCargo(assignedContainers, 'grossWeightKg') : null;
  const gross = allocations.length ? (aesSumCargo(allocations, 'gross') ?? registeredGross)
    : containers.length ? aesSumCargo(containers, 'grossWeightKg') : aesSumCargo(truckCargo, 'gross');
  return {
    trucks, containers, gross,
    net: aesSumCargo(allocations, 'net'),
    bags: aesSumCargo(allocations, 'bags') ?? (containers.length
      ? aesSumCargo(containers, 'bagCount') : aesSumCargo(truckCargo, 'bags'))
  };
}
