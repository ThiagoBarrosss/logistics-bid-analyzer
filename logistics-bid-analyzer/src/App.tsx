import React, { useState, useRef } from 'react';
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { Clipboard, Send, Loader2, Check, AlertCircle, FileSpreadsheet, Trash2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

const SYSTEM_PROMPT = `Você é um assistente especialista em análise de e-mails de licitações logísticas (BIDs) de freight forwarding.

Seu trabalho é ler o e-mail fornecido e extrair as informações relevantes para preencher uma linha de uma planilha de controle de BIDs.

IMPORTANTE:
Retorne obrigatoriamente um objeto JSON com o seguinte formato:
{
  "csvLine": "A linha de dados no formato TSV (separada por TAB)",
  "missingCriticalFields": [
    { "field": "Nome do Campo", "reason": "Breve explicação do porquê está faltando ou zerado" }
  ]
}

Regras para 'csvLine':
- Use apenas a tecla TAB entre os campos.
- Se uma informação for nula ou inexistente, preencha com o número 0.
- Para o campo 'PM in charge', você pode incluir múltiplos responsáveis (ex: FCL, LCL, AIR) separados por vírgula se o BID envolver mais de um modal.
- NÃO escreva nada fora do JSON.
- Siga exatamente a ordem das colunas abaixo (separadas por TAB):

Year	Period	Requested On	Internal Deadline	Customer Name	Tender Name	Phase	Local Tender / Regional Tender/Global Tender	Commercial Lead	BR Sales Office	BR Sales Responsible	Existing Business BR	TM Member	Traffic Direction	PM in charge	Quantity of lanes	Air Import - Annual Shipments	Air Import -  Annual Chargeble Weight 	Air Export - Annual Shipments2	Air Export - Annual Chargeble Weight 	FCL Import - Annual TEUS	FCL Export - Annual TEUS	LCL Import - Annual Shipments	LCL Import - Annual CBMs	LCL Import - Annual Weight	LCL Export - Annual Shipments	LCL  Export - Annual CBMs	LCL  Export - Annual Weight	Start Date Validity	End Date validity	Air 	FCL	LCL	Status

Regras para 'missingCriticalFields':
- Liste apenas os campos importantes que NÃO foram encontrados ou estão como 0 no e-mail.
- Campos a monitorar obrigatoriamente: Period, Requested On, Internal Deadline, Customer Name, Tender Name, Phase, Traffic Direction, Quantity of lanes, Start Date Validity, End Date Validity.
- Para cada campo ausente, forneça uma razão extremamente curta e objetiva (ex: "Não mencionado", "Valor zerado", "Data ausente").

REGRAS DE EXTRAÇÃO:
1. Year: Ano em que o BID foi solicitado.
2. Period: Mês em que o BID foi recebido (ex: Janeiro, Fevereiro...).
3. Requested On: Data em que o email foi enviado ou o BID foi lançado (YYYY-MM-DD).
4. Internal Deadline: Extrair a data do "Internal Deadline" (YYYY-MM-DD).
5. Customer Name: Normalmente no título ou na frase "Recebemos o BID da...".
6. Tender Name: Puxar exatamente o "Subject" (assunto) do e-mail.
7. Phase: Colocar o número do round (ex: 1st round, 2nd round, 3rd round).
8. Local Tender / Regional Tender/Global Tender: Se estiver escrito "BID Local", colocar "Local Tender", caso contrário "Global Tender".
9. Commercial Lead: Identificar o responsável comercial global ou regional.
    - Prioridade 1: Texto explícito como "Commercial lead is: [Nome]" ou "Leading tender manager: [Nome]".
    - Prioridade 2: Se não houver texto explícito, procurar por nomes mencionados no corpo do e-mail que pareçam liderar a estratégia.
    - RESTRIÇÃO: Membros do time de PRODUTO (Matheus Silva, Danielle Sena, Angello Angelli, Beatriz Custodio, Carolina Paula, Estela Lima, Nelson Junior) NÃO podem ser Commercial Leads.
10. BR Sales Office: Sempre "N/A".
11. BR Sales Responsible: Identificar o responsável de vendas local (Brasil).
    - Regra de Ouro: Quase sempre é o primeiro nome mencionado com "@" no início do e-mail (em português), antes de qualquer instrução técnica.
    - Idioma: Deve ser extraído da parte do e-mail escrita em português.
    - Restrição de Posição: NUNCA deve ser extraído após a assinatura dos membros do TM (Bruna Calixto, Thiago Barros ou Thais Monteiro).
    - Restrição de Time: Não pode ser do time de produto (Matheus Silva, Danielle Sena, Angello Angelli, Beatriz Custodio, Carolina Paula, Estela Lima, Nelson Junior).
    - Exemplo: Se vir "@Nome Sobrenome - DSV" seguido de uma pergunta sobre o negócio ou custos, esse é o BR Sales Responsible.
12. Existing Business BR: Geralmente mencionado, caso contrário "No".
13. TM Member: Pessoa que enviou o e-mail (Thiago Barros, Thais Monteiro ou Bruna Calixto).
14. Traffic Direction: "Import", "Export" ou "Both".
15. PM in charge: Baseado em para quem o e-mail foi direcionado:
    - Matheus Silva ou Danielle Sena -> Retornar "LCL"
    - BR.FCL, Angello Angelli, Beatriz Custodio ou Carolina Paula -> Retornar "FCL"
    - Estela Lima ou Nelson Junior -> Retornar "AIR"
16. Quantity of lanes: Soma total de lanes.
17. Colunas de "Shipments": Sempre preencher com 0.
18. Volumes (TEUS, CBM, Weight): Extrair os valores anuais. Se não existir, preencher com 0.
19. Datas de Validade (Start/End Date): Formato YYYY-MM-DD.
20. Air / FCL / LCL (1 ou 0): 1 se o produto estiver no BID, 0 se não.
21. Status: Se a data de recebimento (Requested On) for anterior a 20 de Fevereiro de 2026, o Status deve ser "Submitted". Caso contrário, deve ser "Working".
22. Valores Nulos: Se qualquer campo estiver vazio ou não for encontrado, preencha com 0.`;

interface MissingField {
  field: string;
  reason: string;
}

interface HistoryItem {
  id: string;
  tenderName: string;
  data: string;
  date: string;
  missingFields: MissingField[];
  validated?: boolean;
}

export default function App() {
  const [emailContent, setEmailContent] = useState('');
  const [result, setResult] = useState('');
  const [missingFields, setMissingFields] = useState<MissingField[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [hoveredField, setHoveredField] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>(() => {
    const saved = localStorage.getItem('bid_history');
    return saved ? JSON.parse(saved) : [];
  });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const handleAnalyze = async () => {
    if (!emailContent.trim()) {
      setError('Por favor, cole o conteúdo do e-mail.');
      return;
    }

    setIsLoading(true);
    setError('');
    setResult('');
    setMissingFields([]);

    // Create new abort controller for this request
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const response = await ai.models.generateContent({
        model: "gemini-3.1-flash-lite-preview",
        contents: `Analise o seguinte e-mail e extraia os dados conforme as regras:\n\n${emailContent}`,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          temperature: 0.1,
          responseMimeType: "application/json",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
        },
      });

      // Check if it was cancelled
      if (controller.signal.aborted) return;

      const jsonResponse = JSON.parse(response.text || '{}');
      const text = (jsonResponse.csvLine || '').trim();
      const missing = jsonResponse.missingCriticalFields || [];
      
      setResult(text);
      setMissingFields(missing);

      // Extract Tender Name for history display (it's the 6th column in the TSV)
      const columns = text.split('\t');
      const tenderName = columns[5] || 'Tender sem nome';
      
      const newEntry: HistoryItem = {
        id: crypto.randomUUID(),
        tenderName,
        data: text,
        date: new Date().toLocaleString('pt-BR'),
        missingFields: missing,
        validated: false,
      };

      const updatedHistory = [newEntry, ...history];
      setHistory(updatedHistory);
      localStorage.setItem('bid_history', JSON.stringify(updatedHistory));

    } catch (err: any) {
      if (err.name === 'AbortError') return;
      console.error(err);
      setError('Ocorreu um erro ao processar o e-mail. Verifique se o conteúdo é válido e tente novamente.');
    } finally {
      setIsLoading(false);
      abortControllerRef.current = null;
    }
  };

  const cancelAnalysis = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      setIsLoading(false);
      setError('Análise cancelada pelo usuário.');
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copySelected = () => {
    const selectedData = history
      .filter(item => selectedIds.has(item.id))
      .map(item => item.data)
      .join('\n');
    
    if (selectedData) {
      copyToClipboard(selectedData);
    }
  };

  const toggleSelect = (id: string) => {
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  const toggleValidated = (id: string) => {
    const updatedHistory = history.map(item => 
      item.id === id ? { ...item, validated: !item.validated } : item
    );
    setHistory(updatedHistory);
    localStorage.setItem('bid_history', JSON.stringify(updatedHistory));
  };

  const clearHistory = () => {
    setHistory([]);
    localStorage.removeItem('bid_history');
    setSelectedIds(new Set());
    setShowClearConfirm(false);
  };

  const deleteHistoryItem = (id: string) => {
    const newHistory = history.filter(item => item.id !== id);
    setHistory(newHistory);
    localStorage.setItem('bid_history', JSON.stringify(newHistory));
    
    const newSelectedIds = new Set(selectedIds);
    newSelectedIds.delete(id);
    setSelectedIds(newSelectedIds);
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#1A1A1A] font-sans selection:bg-indigo-100">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-indigo-600 p-2 rounded-lg">
              <FileSpreadsheet className="text-white w-6 h-6" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">BID Analyzer</h1>
          </div>
          <div className="text-sm text-gray-500 font-medium uppercase tracking-wider">
            Logistics Intelligence
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-10 space-y-12">
        <div className="grid grid-cols-1 gap-8">
          {/* Input Section */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-medium flex items-center gap-2">
                Conteúdo do E-mail
                <span className="text-xs font-normal text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">
                  Cole aqui
                </span>
              </h2>
            </div>
            <div className="relative group">
              <textarea
                value={emailContent}
                onChange={(e) => setEmailContent(e.target.value)}
                placeholder="Cole o corpo do e-mail de BID aqui..."
                className="w-full h-80 p-5 bg-white border border-gray-200 rounded-2xl shadow-sm focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all resize-none text-[15px] leading-relaxed placeholder:text-gray-400"
              />
              <div className="absolute bottom-4 right-4">
                <div className="flex items-center gap-2">
                  {isLoading && (
                    <button
                      type="button"
                      onClick={cancelAnalysis}
                      className="text-red-500 hover:text-red-600 text-sm font-medium px-3 py-2 rounded-lg hover:bg-red-50 transition-colors"
                    >
                      Cancelar
                    </button>
                  )}
                  <button
                    onClick={handleAnalyze}
                    disabled={isLoading || !emailContent.trim()}
                    className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 text-white px-6 py-2.5 rounded-xl font-medium flex items-center gap-2 transition-all shadow-lg shadow-indigo-500/20 active:scale-95"
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Analisando...
                      </>
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        Analisar BID
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Error Message */}
          <AnimatePresence>
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="bg-red-50 border border-red-100 text-red-700 px-4 py-3 rounded-xl flex items-center gap-3"
              >
                <AlertCircle className="w-5 h-5 flex-shrink-0" />
                <p className="text-sm font-medium">{error}</p>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Result Section */}
          <AnimatePresence>
            {result && (
              <motion.section
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="space-y-6"
              >
                {/* Missing Fields Warning */}
                {missingFields.length > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 space-y-3">
                    <div className="flex items-center gap-2 text-amber-800 font-semibold">
                      <AlertCircle className="w-5 h-5" />
                      Pontos de Atenção (Campos não encontrados ou zerados)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {missingFields.map((item, idx) => (
                        <div 
                          key={idx} 
                          className="relative"
                          onMouseEnter={() => setHoveredField(`current-${idx}`)}
                          onMouseLeave={() => setHoveredField(null)}
                        >
                          <span className="bg-amber-100 text-amber-700 text-xs font-medium px-2.5 py-1 rounded-lg border border-amber-200 cursor-help flex items-center gap-1.5">
                            {item.field}
                          </span>
                          <AnimatePresence>
                            {hoveredField === `current-${idx}` && (
                              <motion.div
                                initial={{ opacity: 0, y: 5, scale: 0.95 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: 5, scale: 0.95 }}
                                className="absolute bottom-full left-0 mb-2 w-48 bg-gray-900 text-white text-[11px] p-2.5 rounded-xl shadow-xl z-20 pointer-events-none"
                              >
                                <div className="font-bold mb-1 text-amber-400 uppercase tracking-wider">Motivo:</div>
                                {item.reason}
                                <div className="absolute top-full left-4 border-8 border-transparent border-t-gray-900" />
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-medium flex items-center gap-2">
                      Resultado Atual
                      <span className="text-xs font-normal text-green-600 bg-green-50 px-2 py-0.5 rounded-full">
                        Otimizado para Excel
                      </span>
                    </h2>
                    <button
                      onClick={() => copyToClipboard(result)}
                      className="text-sm font-medium text-indigo-600 hover:text-indigo-700 flex items-center gap-1.5 px-3 py-1.5 rounded-lg hover:bg-indigo-50 transition-colors"
                    >
                      {copied ? (
                        <>
                          <Check className="w-4 h-4" />
                          Copiado!
                        </>
                      ) : (
                        <>
                          <Clipboard className="w-4 h-4" />
                          Copiar Linha Atual
                        </>
                      )}
                    </button>
                  </div>
                  <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm overflow-x-auto">
                    <code className="text-[13px] font-mono text-indigo-900 whitespace-pre block">
                      {result}
                    </code>
                  </div>
                </div>
              </motion.section>
            )}
          </AnimatePresence>
        </div>

        {/* History Section */}
        <section className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-semibold">Histórico de BIDs</h2>
              <span className="bg-gray-100 text-gray-600 text-xs font-bold px-2.5 py-1 rounded-full">
                {history.length}
              </span>
            </div>
            <div className="flex items-center gap-3">
              {selectedIds.size > 0 && (
                <button
                  onClick={copySelected}
                  className="bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition-all shadow-lg shadow-green-500/20"
                >
                  <Clipboard className="w-4 h-4" />
                  Copiar Selecionados ({selectedIds.size})
                </button>
              )}
              {history.length > 0 && (
                <div className="relative">
                  <button
                    onClick={() => setShowClearConfirm(!showClearConfirm)}
                    className="text-sm text-red-500 hover:text-red-600 font-medium px-3 py-2 rounded-lg hover:bg-red-50 transition-colors"
                  >
                    Limpar Histórico
                  </button>
                  
                  <AnimatePresence>
                    {showClearConfirm && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 10 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 10 }}
                        className="absolute right-0 top-full mt-2 w-64 bg-white border border-red-100 rounded-2xl shadow-xl p-4 z-50"
                      >
                        <p className="text-sm font-semibold text-gray-900 mb-3">Confirmar exclusão?</p>
                        <p className="text-xs text-gray-500 mb-4">Esta ação não pode ser desfeita e todo o histórico será perdido.</p>
                        <div className="flex gap-2">
                          <button
                            onClick={clearHistory}
                            className="flex-1 bg-red-600 hover:bg-red-700 text-white text-xs font-bold py-2 rounded-lg transition-colors"
                          >
                            Sim, Limpar
                          </button>
                          <button
                            onClick={() => setShowClearConfirm(false)}
                            className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-bold py-2 rounded-lg transition-colors"
                          >
                            Cancelar
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
            </div>
          </div>

          {history.length === 0 ? (
            <div className="bg-white border border-dashed border-gray-300 rounded-3xl p-12 text-center">
              <p className="text-gray-400 font-medium">Nenhum BID analisado ainda.</p>
            </div>
          ) : (
            <div className="bg-white border border-gray-200 rounded-3xl shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200">
                      <th className="p-4 w-12 text-center">
                        <input 
                          type="checkbox" 
                          className="w-4 h-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                          checked={selectedIds.size === history.length && history.length > 0}
                          onChange={() => {
                            if (selectedIds.size === history.length) {
                              setSelectedIds(new Set());
                            } else {
                              setSelectedIds(new Set(history.map(h => h.id)));
                            }
                          }}
                        />
                      </th>
                      <th className="p-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Tender Name</th>
                      <th className="p-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Data da Análise</th>
                      <th className="p-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Atenção</th>
                      <th className="p-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-center">Validado</th>
                      <th className="p-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {history.map((item) => (
                      <tr key={item.id} className="hover:bg-gray-50/50 transition-colors group">
                        <td className="p-4 text-center">
                          <input 
                            type="checkbox" 
                            className="w-4 h-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                            checked={selectedIds.has(item.id)}
                            onChange={() => toggleSelect(item.id)}
                          />
                        </td>
                        <td className="p-4">
                          <p className="text-sm font-medium text-gray-900 truncate max-w-md">
                            {item.tenderName}
                          </p>
                        </td>
                        <td className="p-4">
                          <span className="text-xs text-gray-500">{item.date}</span>
                        </td>
                        <td className="p-4">
                          {item.missingFields && item.missingFields.length > 0 ? (
                            <div 
                              className="relative inline-block"
                              onMouseEnter={() => setHoveredField(`history-${item.id}`)}
                              onMouseLeave={() => setHoveredField(null)}
                            >
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border cursor-help transition-colors ${
                                item.validated 
                                  ? 'bg-green-50 text-green-600 border-green-100' 
                                  : 'bg-amber-100 text-amber-700 border-amber-200'
                              }`}>
                                {item.missingFields.length} campos ausentes
                              </span>
                              <AnimatePresence>
                                {hoveredField === `history-${item.id}` && (
                                  <motion.div
                                    initial={{ opacity: 0, y: -5, scale: 0.95 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: -5, scale: 0.95 }}
                                    className="absolute top-full left-0 mt-2 w-64 bg-gray-900 text-white text-[10px] p-3 rounded-xl shadow-2xl z-30 pointer-events-none"
                                  >
                                    <p className="font-bold text-amber-400 mb-2 uppercase tracking-widest">Detalhes da Atenção:</p>
                                    <ul className="space-y-2">
                                      {item.missingFields.map((mf, i) => (
                                        <li key={i} className="border-l border-amber-500/30 pl-2">
                                          <span className="font-bold block text-gray-300">{mf.field}:</span>
                                          {mf.reason}
                                        </li>
                                      ))}
                                    </ul>
                                    <div className="absolute bottom-full left-4 border-8 border-transparent border-b-gray-900" />
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          ) : (
                            <span className="text-green-500 text-[10px] font-bold">Completo</span>
                          )}
                        </td>
                        <td className="p-4 text-center">
                          <input 
                            type="checkbox" 
                            className="w-4 h-4 rounded border-gray-300 text-green-600 focus:ring-green-500 cursor-pointer"
                            checked={item.validated || false}
                            onChange={() => toggleValidated(item.id)}
                            title="Marcar como validado"
                          />
                        </td>
                        <td className="p-4 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              onClick={() => copyToClipboard(item.data)}
                              className="p-2 text-gray-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-all"
                              title="Copiar esta linha"
                            >
                              <Clipboard className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => deleteHistoryItem(item.id)}
                              className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                              title="Excluir esta análise"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </main>

      <footer className="max-w-5xl mx-auto px-6 py-10 border-t border-gray-200 mt-10">
        <div className="flex flex-col md:flex-row items-center justify-between gap-4 text-sm text-gray-400">
          <p>© 2026 Logistics Intelligence Assistant</p>
          <div className="flex items-center gap-6">
            <span>v1.7.0</span>
            <span className="w-1 h-1 bg-gray-300 rounded-full"></span>
            <span>Powered by Gemini AI</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
