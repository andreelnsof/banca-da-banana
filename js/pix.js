// Gera o "Pix Copia e Cola" (BR Code estático, padrão EMV do Banco Central).
// Não precisa de banco/PSP: o valor e o identificador (txid) vão dentro do código.

function campo(id, valor) {
  const v = String(valor);
  return id + String(v.length).padStart(2, "0") + v;
}

function semAcento(txt, max) {
  return String(txt || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 .\-]/g, "")
    .trim()
    .toUpperCase()
    .slice(0, max);
}

// CRC16-CCITT-FALSE (polinômio 0x1021, inicial 0xFFFF)
export function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

// Chave de telefone precisa do +55. Se a pessoa digitou só números de celular, completa.
export function normalizarChave(chave) {
  const c = String(chave || "").trim();
  if (!c) return "";
  if (c.includes("@")) return c.toLowerCase();
  const digitos = c.replace(/\D/g, "");
  if (c.startsWith("+")) return "+" + digitos;
  // CPF (11) e CNPJ (14) ficam só com dígitos; chave aleatória (EVP) fica como está.
  if (/^[0-9a-f-]{36}$/i.test(c)) return c.toLowerCase();
  return digitos || c;
}

/**
 * @param {{chave:string, nome:string, cidade:string, valor?:number, txid?:string, descricao?:string}} p
 */
export function gerarPixCopiaECola({ chave, nome, cidade, valor, txid, descricao }) {
  const k = normalizarChave(chave);
  if (!k) throw new Error("Chave Pix não configurada");
  let conta = campo("00", "br.gov.bcb.pix") + campo("01", k);
  if (descricao) conta += campo("02", semAcento(descricao, 40));

  const id = String(txid || "***").replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";

  let payload =
    campo("00", "01") +
    campo("26", conta) +
    campo("52", "0000") +
    campo("53", "986") +
    (valor && valor > 0 ? campo("54", Number(valor).toFixed(2)) : "") +
    campo("58", "BR") +
    campo("59", semAcento(nome, 25) || "VENDEDOR") +
    campo("60", semAcento(cidade, 15) || "MANAUS") +
    campo("62", campo("05", id)) +
    "6304";
  return payload + crc16(payload);
}
