# Eficiência: volume, qualidade e custo

**Estado:** ensaios parciais; a comparação autônoma 7.3 permanece pendente.

- **Inicialização (008:298–359).** Mesmo diretório, saudação e Claude Opus 5.5: Ciel 14.643 tokens de entrada e Claude Code 52.702. A diferença de 72,22% mede aquele contexto, não economia financeira prevista. Separar leitura e criação de cache, preço e saída.
- **Investigação controlada.** O [ensaio da fase 7](../../TESTING.md#ensaio-da-fase-7) registrou 14 sessões com ferramenta guiada e uma execução por caso. Índice frio e quente diferiram; o avaliador confere padrões, não a verdade de toda resposta. Não escolher uma ferramenta universal com esse conjunto.
- **Comportamento.** O [ensaio de perfis](../perfis-de-modelo.md) registrou 108 respostas. Duas orientações experimentais não foram promovidas. Testar composição sem autenticação não mede comportamento do modelo real.
- **Recuperação.** A amostra de 61 turnos em [arquitetura](../ciel.md) reduziu bytes em 98,77%, mas uma lista técnica ficou fora da extração. Buscar melhor não recupera dados ausentes.

## Condição para mudar o padrão

Comparar pedidos aberto e guiado com mesmo modelo, esforço, dados, ferramentas elegíveis, prazo e limiar de custo. Registrar acerto, evidência omitida, chamadas redundantes, latência, tokens novos e reutilizados, origem do custo e falhas. Separar cache do índice do cache do provedor. O [script](../../scripts/ciel-investigation.mjs) verifica o gasto periodicamente e antes do próximo cenário, não antes de cada token. Não é um teto rígido.

Usar o cenário local antes de planejar `--live`. Uma rodada paga exige autorização e orçamento próprios; esta auditoria não a executou.
