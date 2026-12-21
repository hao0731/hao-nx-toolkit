export const protobufPlugin = '@hao-nx-toolkit/protobuf';
export { parseProtobufPluginOptions } from '../config/plugin';
export { readBufWorkspace } from '../config/workspace';
export {
  createBundleDependency,
  createBundleInput,
  resolveProtobufContract,
  type ProtobufContractDescriptor,
} from './contract';
