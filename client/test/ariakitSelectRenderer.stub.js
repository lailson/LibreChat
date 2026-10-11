// O subpath é ESM-only no exports do pacote; o dist CJS do @librechat/client
// (que o jest require) não o resolve. Nenhum teste da casa exerce o
// SelectRenderer — o stub só destrava o load.
module.exports = { SelectRenderer: () => null };
