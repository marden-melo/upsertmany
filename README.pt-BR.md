# upsertmany

`upsertMany` para Prisma 7 e PostgreSQL: cria as linhas novas e atualiza as que já existem, em poucos comandos, tudo ou nada.

[![CI](https://github.com/marden-melo/upsertmany/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/upsertmany/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/prisma-extension-upsertmany)](https://www.npmjs.com/package/prisma-extension-upsertmany)

[English](https://github.com/marden-melo/upsertmany/blob/main/README.md)

```ts
const result = await prisma.product.upsertMany({
  by: ['sku'],
  data: [
    { sku: 'A1', name: 'Café', stock: 10 },
    { sku: 'B2', name: 'Açúcar', stock: 4 },
  ],
})
// { count: 2, created: 1, updated: 1 }
```

O Prisma tem `createMany` e `updateMany`, mas [não tem `upsertMany`](https://github.com/prisma/orm/issues/4134). Este pacote acrescenta o método a todos os modelos, com os tipos do seu schema.

## Preparar

```sh
npm install prisma-extension-upsertmany
```

Ele precisa do Prisma 7. `npm install prisma` agora traz o Prisma 8, que [não é suportado](#testado-com), então peça a versão: `npm install -D prisma@7` e `npm install @prisma/client@7 @prisma/adapter-pg@7`.

Você já tem um cliente com um adaptador. Passe o adaptador por `withUpsertMany` e acrescente a extensão:

```ts
import { PrismaPg } from '@prisma/adapter-pg'
import { upsertMany, withUpsertMany } from 'prisma-extension-upsertmany'
import { PrismaClient } from './generated/prisma/client'

const adapter = withUpsertMany(new PrismaPg({ connectionString: process.env.DATABASE_URL }))
export const prisma = new PrismaClient({ adapter }).$extends(upsertMany)
```

Não há nada para gerar, e nada muda no banco.

## Usar

| Opção        |                                                                                   |
| ------------ | --------------------------------------------------------------------------------- |
| `by`         | Os campos de uma chave única: `@id`, `@unique`, `@@id` ou `@@unique`              |
| `data`       | As linhas, como no `createMany`                                                   |
| `createOnly` | Campos gravados quando a linha é criada, e que uma linha existente mantém         |
| `timeout`    | Quanto a transação pode durar, em milissegundos. Por padrão, não há limite        |
| `maxWait`    | Quanto esperar por uma conexão livre, em milissegundos. Por padrão, não há limite |

O `timeout` é conferido entre um comando e outro, então não interrompe um que esteja esperando uma trava.

Numa chave com mais de um campo, use os nomes dos campos, e não o nome da chave:

```ts
await prisma.stock.upsertMany({
  by: ['shopId', 'sku'],
  data: rows,
  createOnly: ['createdBy'],
})
```

O que acontece com uma linha que já existe:

- Os campos que você mandou são atualizados. Os outros ficam como estão, sem voltar ao valor padrão. Cada linha pode ter campos diferentes.
- O `@updatedAt` avança, como em qualquer atualização.
- A chave primária nunca muda, mesmo que você mande outra.

Também funciona dentro de uma transação interativa:

```ts
await prisma.$transaction(async (tx) => {
  await tx.product.upsertMany({ by: ['sku'], data: products })
  await tx.importLog.create({ data: { finishedAt: new Date() } })
})
```

## O que ele não deixa acontecer

- **Metade das linhas.** Todos os comandos de uma chamada ficam numa transação. Se um falha, nada daquela chamada permanece.
- **Chave repetida.** Duas linhas com a mesma chave dão erro antes de qualquer gravação, com a posição das duas. Só você sabe qual está certa. Se só o banco percebe que são iguais, como numa coluna `citext`, tudo é desfeito.
- **Chave com null.** Para uma chave única no PostgreSQL, cada null é diferente dos outros, e a linha seria inserida de novo a cada chamada.
- **Deadlock entre duas chamadas.** As linhas são gravadas na ordem da chave. Veja as exceções em [Limites](#limites).
- **Surpresa silenciosa.** Se o Prisma montar um comando que não é exatamente o esperado, ou se o banco não confirmar todas as linhas, a chamada falha e é desfeita.

Os erros deste pacote são um `UpsertManyError` com um `code`, e com as posições em `rows` quando são sobre algumas das linhas. Eles nunca trazem os valores:

```ts
import { UpsertManyError } from 'prisma-extension-upsertmany'

try {
  await prisma.product.upsertMany({ by: ['sku'], data: rows })
} catch (error) {
  if (error instanceof UpsertManyError && error.code === 'DUPLICATE_KEY') {
    console.log(error.message, error.rows)
  } else throw error
}
```

| `code`              |                                                                           |
| ------------------- | ------------------------------------------------------------------------- |
| `INVALID_OPTIONS`   | Uma opção está errada, como um `by` que não é chave única                 |
| `INVALID_ROW`       | Uma linha tem um campo desconhecido ou está sem valor na chave            |
| `DUPLICATE_KEY`     | Duas linhas têm a mesma chave                                             |
| `NO_UNIQUE_INDEX`   | A chave está no schema, mas não no banco: pode faltar uma migração        |
| `UNSUPPORTED_TABLE` | O PostgreSQL não consegue fazer isso nesta tabela                         |
| `SETUP`             | Faltou o `withUpsertMany`, ou não é o Prisma 7                            |
| `UNEXPECTED`        | Algo não saiu como esperado. Tudo foi desfeito. Por favor, abra uma issue |

Os outros erros são os de sempre do Prisma, como o `P2002` quando uma linha bate em outra chave única.

## Velocidade

Metade das linhas é nova e metade já existe, numa tabela com 11 colunas e 3 chaves únicas. Nas duas primeiras colunas, o banco está no mesmo computador. A última acrescenta 2 ms a cada ida e volta, o que um banco na mesma região pode levar:

|                                       | 1.000 linhas | 10.000 linhas | 1.000 linhas, a 2 ms |
| ------------------------------------- | -----------: | ------------: | -------------------: |
| `upsertMany`                          |       0,12 s |        0,86 s |               0,13 s |
| `upsert`, 10 de cada vez              |       0,18 s |        1,28 s |               0,38 s |
| `$transaction([upsert, upsert, ...])` |       0,39 s |        3,43 s |               4,05 s |
| `INSERT ... ON CONFLICT` à mão        |       0,04 s |        0,20 s |               0,06 s |

Ou seja, não é mágica: perto do banco, ele é cerca de 1,5 vez mais rápido que dez `upsert` de cada vez, que não são tudo ou nada. A diferença cresce com a distância. SQL à mão é de 2 a 4 vezes mais rápido que o `upsertMany`, porque o Prisma confere e converte cada valor.

Com 10.000 linhas, o processo inteiro chegou a cerca de 350 MB com `upsertMany`, 270 MB com dez de cada vez, 659 MB com `$transaction([...])` e 183 MB com SQL à mão. O Node.js com o Prisma e nenhuma linha ocupa 136 MB.

São medianas de 5 rodadas, cada uma num processo novo, em 24 de dezembro de 2026, com Prisma 7.10.1, PostgreSQL 17 em contêiner e Node.js 24.21, num Mac com M4. A demora da rede é simulada. Você pode rodar [o script](https://github.com/marden-melo/upsertmany/blob/main/bench/run.ts) no seu computador.

## Testado com

- Prisma 7.0.1, 7.3.0, 7.8.0, 7.9.1 e 7.10.1, com `@prisma/adapter-pg` e PostgreSQL 17.
- PostgreSQL 14, 15, 16, 17 e 18, com Prisma 7.10.1.
- Os dois geradores: `prisma-client` em todos esses, e `prisma-client-js` com Prisma 7.10.1.
- PgBouncer em modo de transação, com Prisma 7.10.1 e PostgreSQL 17.
- `PrismaNeon`, do `@prisma/adapter-neon` 7.10.1, com um banco no Neon, nas strings de conexão direta e do pooler, com Prisma 7.10.1, `prisma-extension-upsertmany` 0.1.1 e Node.js 24.22.1: o exemplo criou 2 linhas, depois atualizou as duas, e uma transação que lançou erro não deixou nada para trás. Foi um teste manual, fora do CI. O `PrismaNeonHttp` não tem como funcionar, porque não tem transações.

O teste principal grava linhas sorteadas com 45 colunas, de todos os tipos que o Prisma tem para PostgreSQL, uma vez com `upsertMany` e outra com o `upsert` do Prisma, linha por linha, e compara cada coluna das duas tabelas. Outros derrubam a conexão no meio, gravam as mesmas linhas em oito chamadas ao mesmo tempo e põem gatilhos e travas no caminho.

**O Prisma 8 não é suportado.** Ele não tem `@prisma/client` [nem `$extends`](https://github.com/prisma/orm/blob/v8.0.1/docs/architecture%20docs/adrs/ADR%20289%20-%20Prisma%208%20has%20no%20%24extends%20client%20extensions.md), e é disso que este pacote é feito.

## Quando não usar

- **Para poucas linhas**, `upsert` num laço é simples e rápido o bastante.
- **Para importações muito grandes**, SQL escrito à mão é mais rápido, e `COPY` para uma tabela temporária costuma ser ainda mais. Este pacote monta todas as linhas na memória e segura as travas até o fim. Se não precisa ser tudo ou nada, mande o arquivo em partes.
- **Se você precisa receber as linhas de volta**, ou quer na atualização algo que não é o valor enviado, como `{ increment: 1 }`.

## Limites

- Só PostgreSQL, e só com um adaptador (driver adapter). O testado no CI é o `@prisma/adapter-pg`.
- Ele depende de como o Prisma funciona por dentro, e isso pode mudar em qualquer versão. Por isso ele confere cada comando e para quando não o reconhece. Teste antes de atualizar o Prisma.
- Duas chamadas para as mesmas linhas ainda podem entrar em deadlock se usarem chaves diferentes no `by`, ou se tiverem linhas com campos diferentes, que vão em comandos separados, ou se escreverem a mesma chave de jeitos diferentes, como com maiúsculas e minúsculas numa coluna `citext`. Chamadas para linhas diferentes também podem, se usarem os mesmos valores em outra chave única. O PostgreSQL interrompe uma delas, o Prisma dá o erro `P2034`, nada daquela chamada permanece, e você pode repeti-la.
- `prisma.$transaction([...])`, com uma lista, não aceita `upsertMany`. Use a forma com função.
- Numa transação interativa, vale o limite de tempo dela, e o do Prisma é de 5 segundos por padrão. Espere o `upsertMany` terminar antes de começar outras consultas na mesma transação: se ele falhar, o que rodou ao mesmo tempo pode ser desfeito junto.
- Extensões que rodam cada consulta numa transação própria, como algumas de segurança por linha (RLS), são recusadas. Extensões com `query` veem um `createMany`, e não um `upsertMany`. Elas podem mudar as linhas, mas têm de acrescentar ou tirar os mesmos campos em todas.
- Tabelas particionadas ou com regras (`RULE`), chaves únicas com condição (`where`) e relações dentro de `data` não são suportadas.
- Com `@default(autoincrement())`, o PostgreSQL gasta um número mesmo nas linhas atualizadas, como em qualquer upsert, e a sequência fica com buracos.
- É um módulo ES. Apps em CommonJS podem usar `require` nas versões do Node.js que o Prisma 7 aceita: 20.19, 22.12, 24 ou mais novas de cada linha. Nas primeiras da linha 22, o Node.js avisa que isso é experimental.

## Como funciona

Ele chama o `createMany` com `skipDuplicates`, então o Prisma confere e converte cada valor como sempre. No caminho até o banco, o adaptador troca o fim do comando, `ON CONFLICT DO NOTHING`, por `ON CONFLICT (chave) DO UPDATE SET ... RETURNING ...`. Nenhum valor entra no texto do SQL. Todas as outras consultas passam sem mudança.

O log de consultas do Prisma mostra o comando como o Prisma o escreveu, com `DO NOTHING`. O log do banco mostra o que rodou de fato.

Ele não tem dependências.

## Outros caminhos

- `upsert` de cada linha dentro de `$transaction([...])`: tudo ou nada, com uma ou mais idas ao banco por linha.
- `$executeRaw` com `INSERT ... ON CONFLICT`: o mais rápido daqui, e você cuida dos nomes, dos tipos, do `@updatedAt`, do tamanho de cada comando e da ordem das linhas.
- O Prisma pode lançar um `upsertMany` oficial um dia. Se lançar, use o dele. No Prisma 8, o jeito de criar seus próprios métodos é uma [classe de coleção](https://github.com/prisma/orm/tree/v8.0.1).

## Contribuir

O [CONTRIBUTING.md](https://github.com/marden-melo/upsertmany/blob/main/CONTRIBUTING.md) mostra onde está cada coisa. Se o `upsertMany` deixar um valor diferente do que o `upsert` deixaria, abra uma issue: esse é o defeito que mais importa aqui.

## Apoiar

O upsertmany é gratuito e vai continuar assim. Se ele ajudou você, dá para [apoiar no GitHub Sponsors](https://github.com/sponsors/marden-melo), de qualquer país, ou [pelo Mercado Pago](https://link.mercadopago.com.br/hangup), no Brasil.

## Licença

[MIT](https://github.com/marden-melo/upsertmany/blob/main/LICENSE)
