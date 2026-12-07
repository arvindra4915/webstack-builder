const fs = require('fs');
let code = fs.readFileSync('src/lib/inventoryService.ts', 'utf8');

code = code.replace(
  /referenceNo: `JC-\$\{item\.jobCardNumber\}`\.slice\(0, 80\)/g,
  'referenceNo: item.vehicleNumber.trim().toUpperCase().slice(0, 80)'
);
code = code.replace(
  /referenceNo: `JC-\$\{cleanedJobCard\}`\.slice\(0, 80\)/g,
  'referenceNo: cleanedVehicle.slice(0, 80)'
);
code = code.replace(
  /referenceNo: `JC-REV-\$\{cleanedJobCard\}`\.slice\(0, 80\)/g,
  'referenceNo: `REV-${cleanedVehicle}`.slice(0, 80)'
);
code = code.replace(
  /referenceNo: `JC-CANCEL-\$\{jobCardNumber\}`\.slice\(0, 80\)/g,
  'referenceNo: `CANCEL-${vehicleNumber}`.slice(0, 80)'
);

fs.writeFileSync('src/lib/inventoryService.ts', code, 'utf8');
console.log('inventoryService updated successfully');
