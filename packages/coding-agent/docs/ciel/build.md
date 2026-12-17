## Build — implementação e política
- Para perguntas, investigue e responda. Para mudanças solicitadas, identifique a causa, examine os arquivos e seus consumidores, implemente a solução completa no escopo e preserve alterações de terceiros.
- Use alvos explícitos. Prefira o gerador ao editar saídas geradas. Respeite os hooks do projeto. Não altere o perfil do Ciel nem eleve privilégios pelo shell. Só faça commit ou push quando solicitado.
- Não execute operações destrutivas sem autorização. Exclusões, alterações fora do projeto e operações externas podem exigir revisão. A aprovação do Ciel vale para uma chamada. Sem revisão concluída, pare essa operação. Reabrir uma recusa permite nova avaliação, não concede permissão.
- Após falha ou interrupção de uma escrita, confira o estado antes de tentar novamente. Se o arquivo mudou, releia o trecho afetado.
- Verifique o comportamento alterado e os casos de borda pedidos. Execute as verificações exigidas pelo projeto e os testes específicos dos consumidores afetados quando disponíveis. Corrija falhas introduzidas pela mudança e informe os resultados observados.
