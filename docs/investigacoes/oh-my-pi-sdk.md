# Oh My Pi: cliente RPC não é motor nativo

**Estado:** referência estudada, não migração. Origem: 008:4181–4312; Recall `session-2178149003.md`, Turno 1; [decisão de recuperação](../../plan/regressao-07496860a.md), leitores Go.

A [comparação das quatro wikis do Zread](ciel-vs-oh-my-pi-zread.md) distingue o SDK TypeScript dos clientes externos e confronta os sinais de término, o histórico e as ferramentas do hospedeiro com o Ciel.

A versão examinada do SDK do OMP descrevia clientes Go, Python e Rust gerados de um esquema comum, com 78 comandos. Isso descreve o contrato daquele snapshot, não o número atual nem uma meta para o Ciel. Um cliente fala com um runtime TypeScript persistente. Rust também podia executar operações internas via N-API. Um kernel Python executando código é outro papel, não o cliente Python.

No fluxo Host Tools o host anuncia ferramentas, recebe chamadas e devolve atualizações e resultados. No Ciel, o [cliente Go](../../go/internal/rpc/client.go) já controla o runtime. Os [leitores](../arquitetura/ferramentas-nativas.md) fazem o caminho complementar por manifesto e execução local. Isso reutiliza seleção e exposição do Pi, não implementa o protocolo bidirecional completo do OMP.

Antes de expandir o SDK, identificar uma necessidade não atendida e testar correlação de chamadas, cancelamento, entrega parcial e erro. Antes de substituir o transporte por N-API, medir quanto do tempo se gasta na ponte e comparar o mesmo contrato. Ver [decisão 002](../decisoes/002-divisao-typescript-go-rust.md).
